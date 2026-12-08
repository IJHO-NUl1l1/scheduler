import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  FILE_GROUPS,
  ITEM_GROUPS,
  ITEM_SECTIONS,
  NOTE_GROUPS,
  assignIds,
  diffRow,
  isWholeFile,
  itemNotes,
  mergeRow,
  nextHlc,
  parseDocument,
  readItems,
  readNote,
  scopePath,
  writeItems,
  writeNote,
  type Change,
  type Clocks,
  type Groups,
  type ItemData,
  type NoteData,
  type ParsedDocument,
  type Vault,
} from '@scheduler/core';
import type { SyncStatus } from '../shared/api';

/**
 * 볼트(md)와 서버를 맞춘다. 한 번의 동기화는 항상 같은 순서다.
 *   1. 파일을 읽어 마지막 상태와 비교 → 이 기기에서 바뀐 것을 기록
 *   2. 서버에서 바뀐 것을 받아 합치고 파일에 쓴다
 *   3. 이 기기에서 바뀐 것을 올린다
 * 상태(state)는 "파일에 적혀 있는 내용"과 항상 같아야 한다. 그래서 파일을 쓴 다음에만 저장한다.
 */

type Table = 'items' | 'day_notes' | 'files';
type Row = Record<string, unknown> & { clocks: Clocks; deleted: boolean };
export type RemoteRow = Row & { table: Table };

export interface SyncRemote {
  push(device: string, changes: object[]): Promise<{ results: string[] }>;
  pull(since: number): Promise<{ rows: RemoteRow[]; rev: number; more: boolean }>;
  /** 다른 기기의 변경 신호와 (재)연결을 알린다. 돌려주는 함수로 해제 */
  subscribe(device: string, onSignal: () => void): () => void;
}

/** 서버에 닿지 못함 (인터넷 끊김 등) */
export class OfflineError extends Error {}

export interface SyncDeps {
  vault: Vault;
  /** 상태와 백업을 두는 폴더. 사용자마다 다르다 */
  dir: string;
  remote: SyncRemote;
  /** 앱의 다른 수정 작업과 겹치지 않게 실행 */
  exclusive<T>(fn: () => Promise<T>): Promise<T>;
  onStatus?(s: SyncStatus): void;
}

interface Entry {
  table: Table;
  row: Row;
  /** 아직 올리지 못한 묶음 */
  dirty: string[];
}

interface State {
  vault: string;
  device: string;
  /** 여기까지 받음 */
  rev: number;
  entries: Record<string, Entry>;
}

const GROUPS: Record<Table, Groups> = { items: ITEM_GROUPS, day_notes: NOTE_GROUPS, files: FILE_GROUPS };
const LOCAL_DELAY = 2_000;
const RETRY_DELAY = 30_000;
const POLL_INTERVAL = 5 * 60_000;
const PUSH_SIZE = 200;

/** 동기화하는 사이 파일이 바뀌었거나 ID를 바꿈. 처음부터 다시 한다 */
class Restart extends Error {}
class Stopped extends Error {}

export class SyncEngine {
  status: SyncStatus = { state: 'syncing' };
  private state!: State;
  private saved = '';
  private timer: NodeJS.Timeout | undefined;
  private poll: NodeJS.Timeout | undefined;
  private unsubscribe: (() => void) | undefined;
  private running: Promise<void> | null = null;
  private again = false;
  private stopped = false;

  constructor(private readonly deps: SyncDeps) {}

  /** 이 계정이 다른 폴더와 동기화 중이면 시작하지 않는다 (서로 다른 볼트가 섞이지 않게) */
  async start(): Promise<void> {
    if (!(await this.load())) {
      this.setStatus({ state: 'other-vault', message: this.state.vault });
      return;
    }
    if (this.stopped) return;
    this.unsubscribe = this.deps.remote.subscribe(this.state.device, () => void this.sync());
    this.poll = setInterval(() => void this.sync(), POLL_INTERVAL);
    await this.sync();
  }

  /** 멈춘다. 하던 동기화가 끝나면 풀린다 */
  stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    clearInterval(this.poll);
    this.unsubscribe?.();
    return this.running ?? Promise.resolve();
  }

  /** 볼트 파일이 바뀜. 입력이 잠깐 멈추면 동기화한다 */
  changed(): void {
    this.later(LOCAL_DELAY);
  }

  /** 지금 동기화. 이미 하고 있으면 끝난 뒤 한 번 더 한다 */
  sync(): Promise<void> {
    if (this.stopped || !this.poll) return Promise.resolve();
    clearTimeout(this.timer);
    this.again = true;
    this.running ??= this.loop().finally(() => (this.running = null));
    return this.running;
  }

  private later(ms: number): void {
    if (this.stopped || !this.poll) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.sync(), ms);
  }

  private async loop(): Promise<void> {
    let restarts = 0;
    while (this.again && !this.stopped) {
      this.again = false;
      this.setStatus({ ...this.status, state: 'syncing' });
      try {
        await this.once();
        restarts = 0;
        this.setStatus({ state: 'synced', at: new Date().toISOString() });
      } catch (e) {
        if (e instanceof Stopped) return;
        if (e instanceof Restart && restarts++ < 5) {
          this.again = true;
          continue;
        }
        if (!(e instanceof OfflineError)) console.error('[sync]', e);
        const at = this.status.at ? { at: this.status.at } : {};
        this.setStatus({ ...at, state: e instanceof OfflineError ? 'offline' : 'error', message: (e as Error).message });
        this.later(RETRY_DELAY);
      }
    }
  }

  private async once(): Promise<void> {
    const docs = await this.exclusive(() => this.scan());
    await this.save();
    await this.receive(docs);
    await this.save();
    await this.send();
    await this.save();
  }

  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    return this.deps.exclusive(() => {
      if (this.stopped) throw new Stopped();
      return fn();
    });
  }

  // ── 1. 이 기기에서 바뀐 것 ──

  private async scan(): Promise<Map<string, ParsedDocument>> {
    const { vault } = this.deps;
    let docs = await vault.allDocs();
    if (await this.writeIds(assignIds(docs), docs)) docs = await vault.allDocs();

    const { entries } = this.state;
    const keys = new Map(Object.values(entries).flatMap((e) => (e.table === 'items' ? [[e.row['id'] as string, e.row['sort_key'] as string]] : [])));
    const live = new Set<string>();
    for (const doc of docs) {
      for (const item of readItems(doc, keys)) {
        const key = `i:${item.id}`;
        live.add(key);
        await this.record(key, 'items', { ...item, deleted: false }, doc.file);
      }
      const note = readNote(doc);
      if (!note) continue;
      const key = `n:${note.scope}:${note.scope_key}`;
      live.add(key);
      // 아직 모르는 파일의 빈 칸은 "지움"이 아니다
      await this.record(key, 'day_notes', entries[key] ? note : withoutNulls(note), doc.file);
    }
    // 로드맵은 파일을 통째로
    const wholes: ParsedDocument[] = [];
    for (const file of await vault.listWholeFiles()) {
      const [content, doc] = await Promise.all([vault.read(file), vault.readDoc(file)]);
      if (content === null || !doc) continue;
      wholes.push(doc);
      live.add(`f:${file}`);
      await this.record(`f:${file}`, 'files', { path: file, content, deleted: false }, file);
    }

    // 폴더가 비었거나 연결이 끊긴 것을 "모두 삭제"로 보고 서버까지 지우지 않게, 대부분이 사라졌으면 파일을 되살린다
    const known = Object.entries(entries).filter(([, e]) => !e.row.deleted && fileOf(e) !== null);
    const items = known.filter(([, e]) => e.table === 'items');
    const gone = known.filter(([key]) => !live.has(key));
    const lost = gone.filter(([, e]) => e.table === 'items').length;
    const files = known.filter(([, e]) => e.table === 'files').length;
    const lostFiles = gone.filter(([, e]) => e.table === 'files').length;
    const all = new Map([...docs, ...wholes].map((d) => [d.file, d]));
    if ((lost && (!docs.length || (lost >= 5 && lost >= items.length * 0.8))) || (lostFiles >= 3 && lostFiles === files)) {
      console.warn(`[sync] 항목 ${items.length}개 중 ${lost}개, 로드맵 파일 ${files}개 중 ${lostFiles}개가 사라져서 파일을 되살립니다`);
      await this.write(entries, new Set(gone.map(([, e]) => fileOf(e)!)), all);
      throw new Restart();
    }
    for (const [key, e] of gone) {
      const empty = Object.fromEntries(Object.keys(NOTE_GROUPS).map((c) => [c, null]));
      await this.record(key, e.table, e.table === 'day_notes' ? { ...empty, deleted: false } : { deleted: true }, fileOf(e)!);
    }
    return all;
  }

  /** 마지막 상태와 다르면 바뀐 묶음을 기록한다. 시각은 파일을 고친 때로 해서, 꺼져 있던 동안의 수정도 제때로 친다 */
  private async record(key: string, table: Table, cur: Partial<Row>, file: string): Promise<void> {
    const e = this.state.entries[key];
    const change = diffRow<Row>(e?.row ?? null, cur, GROUPS[table], '-');
    if (!change) return;
    const hlc = nextHlc(Object.values(e?.row.clocks ?? {}).sort().at(-1) ?? null, this.state.device, await this.mtime(file));
    const groups = Object.keys(change.clocks);
    change.clocks = Object.fromEntries(groups.map((g) => [g, hlc]));
    const base: Row = e?.row ?? { ...cur, origin: hlc, deleted: false, clocks: {} };
    this.state.entries[key] = { table, row: mergeRow<Row>(base, change, GROUPS[table]), dirty: [...new Set([...(e?.dirty ?? []), ...groups])] };
  }

  private async mtime(file: string): Promise<number> {
    try {
      return Math.floor((await fs.stat(this.deps.vault.abs(file))).mtimeMs);
    } catch {
      return Date.now();
    }
  }

  private async writeIds(changed: Map<string, string[]>, docs: ParsedDocument[]): Promise<boolean> {
    for (const [file, lines] of changed) await this.modify(file, docs.find((d) => d.file === file), () => lines);
    return changed.size > 0;
  }

  // ── 2. 받기 ──

  private async receive(docs: Map<string, ParsedDocument>): Promise<void> {
    const next = structuredClone(this.state);
    const files = new Set<string>();
    const clash: string[] = [];
    for (let more = true; more; ) {
      const page = await this.deps.remote.pull(next.rev);
      for (const row of page.rows) this.accept(next.entries, row, files, clash);
      ({ rev: next.rev, more } = page);
    }
    if (clash.length) await this.renumber(clash);
    if (files.size) await this.exclusive(() => this.write(next.entries, files, docs));
    else if (this.stopped) throw new Stopped();
    this.state = next;
  }

  private accept(entries: Record<string, Entry>, remote: RemoteRow, files: Set<string>, clash: string[]): void {
    const { table, rev: _r, updated_at: _u, device_id: _d, source: _s, extra: _e, ...row } = remote;
    const key = table === 'items' ? `i:${row['id']}` : table === 'files' ? `f:${row['path']}` : `n:${row['scope']}:${row['scope_key']}`;
    const e = entries[key];
    if (e && e.row['origin'] !== row['origin'] && table === 'items') {
      // 볼트를 복사한 PC라면 같은 항목이다. 내용도 위치도 다르면 우연히 ID가 겹친 다른 항목
      const alike = e.row['text'] === row['text'] || (e.row['scope'] === row['scope'] && e.row['scope_key'] === row['scope_key']);
      if (!alike) {
        clash.push(row['id'] as string);
        return;
      }
    }
    const merged = e ? mergeRow<Row>(row as Row, pick(e, GROUPS[table]), GROUPS[table]) : (row as Row);
    const after: Entry = { table, row: merged, dirty: (e?.dirty ?? []).filter((g) => merged.clocks[g] !== row.clocks[g]) };
    entries[key] = after;
    if (e && !diffRow<Row>(e.row, merged, GROUPS[table], '-')) return;
    for (const x of [e, after]) {
      // 통째 파일은 지워진 것도 반영한다 (파일 삭제)
      const file = x && (!x.row.deleted || table === 'files') ? fileOf(x) : null;
      if (file) files.add(file);
    }
  }

  /** files를 entries 내용대로 쓴다 */
  private async write(entries: Record<string, Entry>, files: Set<string>, docs: Map<string, ParsedDocument>): Promise<void> {
    const { vault } = this.deps;
    const rows = new Map<string, ItemData[]>([...files].map((f) => [f, []]));
    const notes = new Map<string, NoteData>();
    const wholes = new Map<string, string | null>([...files].filter(isWholeFile).map((f) => [f, null]));
    for (const e of Object.values(entries)) {
      const file = e.row.deleted ? null : fileOf(e);
      if (!file || !files.has(file)) continue;
      if (e.table === 'files') wholes.set(file, e.row['content'] as string);
      else if (e.table === 'items') rows.get(file)!.push(e.row as unknown as ItemData);
      else notes.set(file, { headline: null, memo: null, extra_sections: null, frontmatter_extra: null, ...(e.row as Partial<NoteData>) } as NoteData);
    }
    // 하나라도 그 사이 바뀌었으면 쓰기 전에 그만둔다
    for (const f of files) if ((await vault.readDoc(f)) !== (docs.get(f) ?? null)) throw new Restart();

    const attached = new Map([...files].flatMap((f) => [...(docs.has(f) ? itemNotes(docs.get(f)!) : [])]));
    // 항목이 새로 들어오는 파일부터 쓴다. 도중에 꺼져도 옮기던 항목이 사라지지 않는다
    const gains = (f: string) => {
      const here = new Set(docs.get(f)?.items.map((i) => i.id));
      return rows.get(f)!.some((r) => !here.has(r.id));
    };
    for (const [f, content] of wholes) {
      if (content === null) await vault.remove(f);
      else if ((await vault.read(f)) !== content) await vault.writeAtomic(f, content);
    }
    for (const f of [...files].filter((f) => !wholes.has(f)).sort((a, b) => Number(gains(b)) - Number(gains(a)))) {
      await this.modify(f, docs.get(f), (doc) => {
        const lines = writeItems(doc, rows.get(f)!, attached);
        const note = notes.get(f);
        return note ? writeNote(parseDocument(lines.join('\n'), f), note) : lines;
      });
    }
  }

  private async modify(file: string, seen: ParsedDocument | undefined, fn: (doc: ParsedDocument) => string[]): Promise<void> {
    await this.deps.vault.modify(file, (doc) => {
      if (seen && !equal(seen.lines, doc.lines)) throw new Restart();
      const lines = fn(doc);
      return equal(lines, doc.lines) ? null : lines;
    });
  }

  /** 다른 항목이 이미 쓰는 ID: 이 기기의 항목에 새 ID를 붙이고 처음부터 다시 */
  private async renumber(ids: string[]): Promise<never> {
    await this.exclusive(async () => {
      const docs = await this.deps.vault.allDocs();
      await this.writeIds(assignIds(docs, ids), docs);
      for (const id of ids) delete this.state.entries[`i:${id}`];
    });
    await this.save();
    throw new Restart();
  }

  // ── 3. 올리기 ──

  private async send(): Promise<void> {
    const { entries, device } = this.state;
    const clash: string[] = [];
    for (;;) {
      const batch = Object.values(entries).filter((e) => e.dirty.length).slice(0, PUSH_SIZE);
      if (!batch.length) break;
      if (this.stopped) throw new Stopped();
      const { results } = await this.deps.remote.push(
        device,
        batch.map((e) => {
          const { id, origin, scope, scope_key, path } = e.row;
          const key = e.table === 'items' ? { id, origin } : e.table === 'files' ? { path } : { scope, scope_key };
          return { table: e.table, ...key, ...pick(e, GROUPS[e.table]) };
        }),
      );
      batch.forEach((e, i) => {
        const all = Object.keys(e.row.clocks);
        if (results[i] === 'missing' && e.dirty.length < all.length) {
          e.dirty = all;
          return;
        }
        if (results[i] === 'id_taken') clash.push(e.row['id'] as string);
        else if (results[i] !== 'ok') console.warn(`[sync] 서버가 받지 않은 항목: ${results[i]}`);
        e.dirty = [];
      });
      await this.save();
    }
    if (clash.length) await this.renumber(clash);
  }

  // ── 상태 저장 ──

  private get file(): string {
    return path.join(this.deps.dir, 'state.json');
  }

  /** 다른 볼트의 상태면 false */
  private async load(): Promise<boolean> {
    const root = this.deps.vault.root;
    try {
      this.saved = await fs.readFile(this.file, 'utf8');
      this.state = JSON.parse(this.saved) as State;
      return path.relative(this.state.vault, root) === '';
    } catch {
      // 처음 연결: 합치기 전에 볼트를 복사해 둔다
      const backup = path.join(this.deps.dir, 'backup', new Date().toISOString().replace(/[:.]/g, '-'));
      for (const file of await this.deps.vault.listNotes()) {
        await fs.mkdir(path.dirname(path.join(backup, file)), { recursive: true });
        await fs.copyFile(this.deps.vault.abs(file), path.join(backup, file));
      }
      this.state = { vault: root, device: randomUUID(), rev: 0, entries: {} };
      return true;
    }
  }

  private async save(): Promise<void> {
    const text = JSON.stringify(this.state);
    if (text === this.saved) return;
    await fs.mkdir(this.deps.dir, { recursive: true });
    await fs.writeFile(`${this.file}.tmp`, text);
    await fs.rename(`${this.file}.tmp`, this.file);
    this.saved = text;
  }

  private setStatus(s: SyncStatus): void {
    this.status = s;
    if (!this.stopped) this.deps.onStatus?.(s);
  }
}

/** 행이 적힐 파일. md로 쓸 수 없는 행(모르는 섹션 등)은 null이고, 파일에 없어도 삭제로 보지 않는다 */
function fileOf(e: Entry): string | null {
  if (e.table === 'files') return isWholeFile(e.row['path'] as string) ? (e.row['path'] as string) : null;
  const r = e.row as unknown as ItemData;
  if (e.table === 'items' && (!r.text || !(ITEM_SECTIONS as readonly string[]).includes(r.section))) return null;
  return scopePath(r.scope, r.scope_key);
}

/** 아직 올리지 못한 묶음만 담은 변경 */
function pick(e: Entry, groups: Groups): Change<Row> {
  const out: Record<string, unknown> = {};
  for (const g of e.dirty) for (const col of groups[g] ?? []) out[col] = e.row[col];
  return { ...out, clocks: Object.fromEntries(e.dirty.map((g) => [g, e.row.clocks[g]!])) } as Change<Row>;
}

const withoutNulls = (o: object) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null));
const equal = (a: string[], b: string[]) => a.length === b.length && a.every((l, i) => l === b[i]);
