import { mkdtemp, mkdir, readFile, readdir, rename, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { Vault, setMemo, addTask, completeTask, deleteTask, moveTask, reorderTask, setHeadline, updateTask } from '@scheduler/core';
import { openDb, runAs } from '../../../supabase/tests/db';
import { OfflineError, SyncEngine, type SyncRemote } from '../src/main/sync';

const USER = '00000000-0000-4000-8000-00000000000a';
const DAY = 'Daily/2026-12-03.md';
let db: Awaited<ReturnType<typeof openDb>>;
let lock: Promise<unknown> = Promise.resolve();
let open: Pc[] = [];

/** 가상 PC: 볼트 폴더와 동기화 엔진. 서버는 실제 DB 함수 */
class Pc {
  online = true;
  engine!: SyncEngine;
  vault!: Vault;
  private queue: Promise<unknown> = Promise.resolve();
  constructor(readonly root: string) {}

  static async create(files: Record<string, string> = {}): Promise<Pc> {
    const pc = new Pc(await mkdtemp(path.join(tmpdir(), 'sync-test-')));
    for (const [f, text] of Object.entries(files)) await pc.put(f, text);
    await pc.start();
    open.push(pc);
    return pc;
  }
  exclusive = <T>(fn: () => Promise<T>): Promise<T> => {
    const job = this.queue.then(fn);
    this.queue = job.catch(() => {});
    return job;
  };
  /** 앱을 켠다 */
  async start(): Promise<void> {
    this.vault = new Vault(path.join(this.root, 'vault'));
    const rpc = async (sql: string, args: unknown[]) => {
      if (!this.online) throw new OfflineError('offline');
      const job = lock.then(() => runAs<{ r: never }>(db, USER, sql, args));
      lock = job.catch(() => {});
      return (await job)[0]!.r;
    };
    const remote: SyncRemote = {
      push: (device, changes) => rpc('select push_changes($1, $2::jsonb) r', [device, JSON.stringify(changes)]),
      pull: (since) => rpc('select pull_changes($1, 7) r', [since]),
      subscribe: () => () => {},
    };
    this.engine = new SyncEngine({ vault: this.vault, dir: path.join(this.root, 'state'), remote, exclusive: this.exclusive });
    await this.engine.start();
  }
  async put(file: string, text: string, ageSec = 0): Promise<void> {
    const p = path.join(this.root, 'vault', file);
    await mkdir(path.dirname(p), { recursive: true });
    await writeFile(p, text);
    const t = Date.now() / 1000 - ageSec;
    await utimes(p, t, t);
  }
  read = (file = DAY) => readFile(path.join(this.root, 'vault', file), 'utf8');
  async sync(): Promise<void> {
    await this.engine.sync();
    if (this.online) expect(this.engine.status).toMatchObject({ state: 'synced' });
  }
  /** 파일 전체 (할 일이 있는 줄만) */
  async all(): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    for (const f of await this.vault.listNotes()) {
      const text = (await this.read(f)).split('\n').filter((l) => l.trim() && !/^(---|##|date:|month:|year:)/.test(l)).join('\n');
      if (text) out[f] = text;
    }
    return out;
  }
}
const day = (...lines: string[]) => `---\ndate: 2026-12-03\n---\n## 할 일\n${lines.map((l) => `${l}\n`).join('')}\n## 메모\n`;
const server = async () => (await db.query<{ id: string; text: string; deleted: boolean }>('select id, text, deleted from items order by id')).rows;

beforeAll(async () => void (db = await openDb()), 60_000);
beforeEach(async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  await db.exec('delete from auth.users');
  await db.query('insert into auth.users values ($1)', [USER]);
});
afterEach(async () => {
  for (const pc of open) {
    pc.engine.stop();
    await rm(pc.root, { recursive: true, force: true });
  }
  open = [];
});

it('한 PC의 볼트를 올리고 다른 PC에서 그대로 받는다', async () => {
  const a = await Pc.create({
    [DAY]: day('- [ ] 부모 🆔 aaa111', '  - [x] 자식 🆔 bbb222 ✅ 2026-12-03', '- 14:00 회의').replace('## 메모\n', '## 메모\n메모 글\n').replace('\n---\n', '\nheadline: 제목\n---\n'),
    'Monthly/2026-12.md': '---\nmonth: 2026-12\n---\n## 목표\n- [ ] 목표 🆔 ggg111\n',
  });
  expect(await a.read()).toMatch(/- 14:00 회의 🆔 \w{6}/);
  const b = await Pc.create();
  expect(await b.all()).toEqual(await a.all());
  expect(await b.read()).toBe(await a.read());
});

it('서로의 수정, 완료, 순서, 이동, 삭제가 오간다', async () => {
  const a = await Pc.create({ [DAY]: day('- [ ] 하나 🆔 aaa111', '- [ ] 둘 🆔 bbb222', '- [ ] 셋 🆔 ccc333', '  딸린 글') });
  const b = await Pc.create();
  await completeTask(a.vault, 'aaa111', '2026-12-03', true);
  await reorderTask(a.vault, 'ccc333', 'aaa111', 'before');
  await a.sync();
  await updateTask(b.vault, 'bbb222', { due: '2026-12-10' });
  await b.sync();
  await a.sync();
  expect(await a.all()).toEqual({ [DAY]: '- [ ] 셋 🆔 ccc333\n  딸린 글\n- [x] 하나 🆔 aaa111 ✅ 2026-12-03\n- [ ] 둘 📅 2026-12-10 🆔 bbb222' });
  await moveTask(b.vault, 'ccc333', '2026-12-04');
  await deleteTask(b.vault, 'aaa111');
  await b.sync();
  await a.sync();
  expect(await a.all()).toEqual({ [DAY]: '- [ ] 둘 📅 2026-12-10 🆔 bbb222', 'Daily/2026-12-04.md': '- [ ] 셋 🆔 ccc333\n  딸린 글' });
});

it('오프라인에서 고친 것도 고친 시각 순서로 합친다', async () => {
  const a = await Pc.create({ [DAY]: day('- [ ] 원래 🆔 aaa111') });
  const b = await Pc.create();
  a.online = false;
  await a.put(DAY, day('- [x] A가 먼저 🆔 aaa111'), -5);
  await a.sync();
  expect(a.engine.status.state).toBe('offline');
  await b.put(DAY, day('- [ ] B가 나중 🆔 aaa111'), -10);
  await b.sync();
  a.online = true;
  await a.sync();
  await b.sync();
  for (const pc of [a, b]) expect((await pc.all())[DAY]).toBe('- [x] B가 나중 🆔 aaa111');
});

it('로드맵 파일은 통째로 오가고, 나중에 고친 쪽이 이기고, 지우면 같이 지워진다', async () => {
  const SEC = 'Roadmap/공부.md';
  const EVERY = 'Roadmap/_everyday.md';
  const a = await Pc.create({
    [SEC]: '---\nkind: study\n---\n## Ethernaut #study\n- [ ] 01 Fallback 🆔 eth001\n',
    [EVERY]: '- [ ] 물 2L ➕ 2026-12-01 🆔 rt0001\n',
    'Roadmap/_categories.md': '- 공부 #study 🎨 #3b82f6\n',
  });
  const b = await Pc.create();
  for (const f of [SEC, EVERY, 'Roadmap/_categories.md']) expect(await b.read(f)).toBe(await a.read(f));
  // 로드맵 줄의 🆔은 Daily처럼 따로 행을 만들지 않는다
  expect(await server()).toEqual([]);

  // 둘 다 오프라인에서 고치면 나중에 고친 파일 전체가 남는다
  a.online = false;
  await a.put(SEC, '## A가 먼저\n', -5);
  await a.sync();
  await b.put(SEC, '## B가 나중\n', -10);
  await b.sync();
  a.online = true;
  await a.sync();
  await b.sync();
  for (const pc of [a, b]) expect(await pc.read(SEC)).toBe('## B가 나중\n');

  await rm(path.join(b.root, 'vault', EVERY));
  await b.sync();
  await a.sync();
  expect(await a.vault.read(EVERY)).toBeNull();
  await a.put('Roadmap/운동.md', '## 하체\n');
  await a.sync();
  await b.sync();
  expect(await b.vault.listWholeFiles()).toEqual(['Roadmap/_categories.md', 'Roadmap/공부.md', 'Roadmap/운동.md'].sort());
});

it('할 일 메모가 오가고, 메모를 고쳐도 하위 할 일은 그대로', async () => {
  const a = await Pc.create({ [DAY]: day('- [ ] 07 Force 🆔 aaa111', '  - [ ] 초안 🆔 bbb222') });
  const b = await Pc.create();
  await setMemo(a.vault, 'aaa111', 'selfdestruct\n- 막힌 곳');
  await a.sync();
  await b.sync();
  expect((await b.all())[DAY]).toBe('- [ ] 07 Force 🆔 aaa111\n  selfdestruct\n  \\- 막힌 곳\n  - [ ] 초안 🆔 bbb222');
  await setMemo(b.vault, 'aaa111', null);
  await b.sync();
  await a.sync();
  expect((await a.all())[DAY]).toBe('- [ ] 07 Force 🆔 aaa111\n  - [ ] 초안 🆔 bbb222');
});

it('앱이 꺼진 동안 고친 것을 켤 때 올린다', async () => {
  const a = await Pc.create({ [DAY]: day('- [ ] 하나 🆔 aaa111') });
  a.engine.stop();
  await a.put(DAY, day('- [ ] 하나 🆔 aaa111', '- [ ] 꺼진 동안 추가'));
  await a.start();
  expect((await server()).map((r) => r.text).sort()).toEqual(['꺼진 동안 추가', '하나']);
});

it('복사해 둔 오래된 볼트를 연결해도 중복되거나 새 내용을 덮지 않는다', async () => {
  const old = day('- [ ] 옛 내용 🆔 aaa111', '- [ ] 지울 것 🆔 bbb222').replace('## 메모\n', '## 메모\n옛 메모\n');
  const a = await Pc.create();
  await a.put(DAY, old, 3600);
  await a.sync();
  await a.put(DAY, day('- [ ] 새 내용 🆔 aaa111').replace('## 메모\n', '## 메모\n새 메모\n'));
  await a.sync();
  const b = new Pc(await mkdtemp(path.join(tmpdir(), 'sync-test-')));
  open.push(b);
  await b.put(DAY, old, 3600);
  await b.start();
  expect(await b.all()).toEqual({ [DAY]: '- [ ] 새 내용 🆔 aaa111\n새 메모' });
  const [backup] = await readdir(path.join(b.root, 'state/backup'));
  expect(await readFile(path.join(b.root, 'state/backup', backup!, DAY), 'utf8')).toBe(old);
});

it('우연히 같은 ID를 쓴 다른 항목은 둘 다 남는다', async () => {
  await Pc.create({ [DAY]: day('- [ ] 할 일 🆔 aaa111') });
  const b = await Pc.create({ 'Inbox.md': '## 할 일\n- [ ] 전혀 다른 것 🆔 aaa111\n' });
  const all = await b.all();
  expect(all[DAY]).toBe('- [ ] 할 일 🆔 aaa111');
  expect(all['Inbox.md']).toMatch(/^- \[ \] 전혀 다른 것 🆔 (?!aaa111)\w{6}$/);
  expect(await server()).toHaveLength(2);
});

it('볼트 폴더가 사라지거나 비어도 서버를 지우지 않고 되살린다', async () => {
  const lines = Array.from({ length: 8 }, (_, i) => `- [ ] 일 ${i} 🆔 item0${i}`);
  const a = await Pc.create({ [DAY]: day(...lines) });
  await rename(path.join(a.root, 'vault'), path.join(a.root, 'moved'));
  await a.sync();
  expect((await server()).filter((r) => r.deleted)).toEqual([]);
  expect((await a.all())[DAY]).toBe(lines.join('\n'));
  await a.put(DAY, day());
  await a.sync();
  expect((await a.all())[DAY]).toBe(lines.join('\n'));
});

it('다른 볼트를 열면 동기화하지 않는다', async () => {
  const a = await Pc.create({ [DAY]: day('- [ ] 하나 🆔 aaa111') });
  a.engine.stop();
  const other = new SyncEngine({
    vault: new Vault(path.join(a.root, 'other')), dir: path.join(a.root, 'state'), exclusive: a.exclusive,
    remote: { push: () => Promise.reject(new Error('x')), pull: () => Promise.reject(new Error('x')), subscribe: () => { throw new Error('x'); } },
  });
  await other.start();
  await other.sync();
  expect(other.status).toEqual({ state: 'other-vault', message: a.vault.root });
});

it('받는 사이 파일을 고쳐도 잃지 않는다', async () => {
  const a = await Pc.create({ [DAY]: day('- [ ] 하나 🆔 aaa111') });
  const b = await Pc.create();
  await updateTask(a.vault, 'aaa111', { due: '2026-12-09' });
  await a.sync();
  const run = b.exclusive;
  let calls = 0;
  (b.engine as unknown as { deps: { exclusive: typeof run } }).deps.exclusive = async (fn) => {
    // 읽기(1번째)와 쓰기(2번째) 사이에 다른 프로그램이 저장
    if (++calls === 2) await b.put(DAY, day('- [ ] 하나 🆔 aaa111', '- [ ] 끼어든 줄 🆔 zzz999'));
    return run(fn);
  };
  await b.sync();
  await a.sync();
  for (const pc of [a, b]) expect((await pc.all())[DAY]).toBe('- [ ] 하나 📅 2026-12-09 🆔 aaa111\n- [ ] 끼어든 줄 🆔 zzz999');
});

it('무작위로 고치고 끊겨도 결국 세 PC가 같아지고 더 올릴 것이 없다', async () => {
  let seed = 5;
  const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  const pcs = [await Pc.create({ [DAY]: day('- [ ] 시작 🆔 start0') }), await Pc.create(), await Pc.create()];
  const dates = ['2026-12-03', '2026-12-04', undefined];
  for (let t = 0; t < 250; t++) {
    const pc = pcs[rnd(3)]!;
    const v = pc.vault;
    const ids = (await v.allDocs()).flatMap((d) => d.items.flatMap((i) => i.id ?? []));
    const id = ids[rnd(ids.length || 1)];
    try {
      const op = rnd(9);
      if (op < 2 || !id) await addTask(v, { text: `일 ${t}`, ...(rnd(2) && id ? { parentRef: id } : dates[rnd(3)] ? { date: dates[rnd(3)] ?? '2026-12-03' } : {}) });
      else if (op === 2) await completeTask(v, id, '2026-12-03', !!rnd(2));
      else if (op === 3) await updateTask(v, id, { text: `고침 ${t}` });
      else if (op === 4) await moveTask(v, id, dates[rnd(3)]);
      else if (op === 5 && rnd(2)) await deleteTask(v, id);
      else if (op === 6) await reorderTask(v, id, ids[rnd(ids.length)]!, rnd(2) ? 'before' : 'after');
      else if (op === 7) await setHeadline(v, '2026-12-03', `제목 ${t}`);
    } catch {
      // 할 수 없는 작업(형제가 아닌 순서 바꾸기 등)
    }
    pc.online = rnd(4) > 0;
    if (rnd(2)) await pc.sync();
  }
  for (const pc of pcs) pc.online = true;
  for (let i = 0; i < 4; i++) for (const pc of pcs) await pc.sync();
  const want = await pcs[0]!.all();
  for (const pc of pcs) expect(await pc.all()).toEqual(want);
  const rev = async () => (await db.query('select max(rev) r, count(*) filter (where not deleted) n from items')).rows[0];
  const before = await rev();
  for (const pc of pcs) await pc.sync();
  expect(await rev()).toEqual(before);
  const ids = (await pcs[0]!.vault.allDocs()).flatMap((d) => d.items.map((i) => i.id));
  expect(new Set(ids).size).toBe(ids.length);
  expect(Number((before as { n: number }).n)).toBe(ids.length);
}, 120_000);
