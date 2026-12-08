import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import type { Item } from './model.js';
import { MEMO_SECTION, TASK_SECTION, parseDocument, type ParsedDocument } from './parse/document.js';
import { appendToSection, joinLines } from './write/edit.js';
import { generateId } from './ids.js';
import { isWholeFile } from './sync/merge.js';
import { parseRoutineRef, routineLine, routineTemplates } from './routines.js';

export const DAILY_DIR = 'Daily';
export const MONTHLY_DIR = 'Monthly';
export const YEARLY_DIR = 'Yearly';
export const INBOX_FILE = 'Inbox.md';
export const ROADMAP_DIR = 'Roadmap';
export const CATEGORIES_FILE = `${ROADMAP_DIR}/_categories.md`;
export const EVERYDAY_FILE = `${ROADMAP_DIR}/_everyday.md`;

export const dailyPath = (date: string) => `${DAILY_DIR}/${date}.md`;
export const monthlyPath = (month: string) => `${MONTHLY_DIR}/${month}.md`;
export const yearlyPath = (year: string) => `${YEARLY_DIR}/${year}.md`;
export const roadmapPath = (section: string) => `${ROADMAP_DIR}/${section}.md`;

/** 새 파일을 만들 때 쓰는 기본 내용 */
export function initialContent(rel: string): string {
  let m: RegExpExecArray | null;
  if ((m = /^Daily\/(\d{4}-\d{2}-\d{2})\.md$/.exec(rel))) {
    return `---\ndate: ${m[1]}\n---\n## 할 일\n\n## 메모\n`;
  }
  if ((m = /^Monthly\/(\d{4}-\d{2})\.md$/.exec(rel))) {
    return `---\nmonth: ${m[1]}\n---\n## 목표\n\n## 메모\n`;
  }
  if ((m = /^Yearly\/(\d{4})\.md$/.exec(rel))) {
    return `---\nyear: ${m[1]}\n---\n## 목표\n`;
  }
  if (rel === INBOX_FILE) return `## 할 일\n`;
  if (/^Roadmap\/[^/_.][^/]*\.md$/.test(rel)) return `---\nkind: list\n---\n`;
  return '';
}

export interface VaultOptions {
  /** 이 볼트가 파일을 쓴 직후 호출. 앱이 자기 변경을 구분할 때 쓴다 */
  onWrite?: (rel: string, content: string) => void;
  /** 이 볼트가 파일을 지운 직후 호출 */
  onRemove?: (rel: string) => void;
}

export class VaultError extends Error {}

export class Vault {
  readonly root: string;
  private readonly onWrite: ((rel: string, content: string) => void) | undefined;
  private readonly onRemove: ((rel: string) => void) | undefined;
  /**
   * 파싱 결과 캐시. 파일의 수정 시각·크기가 같으면 다시 읽고 파싱하지 않는다.
   * 조회는 매번 볼트 전체(수백 개 파일)를 훑으므로, 바뀐 파일만 다시 읽어 조회 시간을 크게 줄인다.
   * 바깥 편집기(Obsidian 등)가 고쳐도 수정 시각이 바뀌니 그대로 맞다. 돌려준 문서는 읽기 전용으로 쓴다.
   */
  private readonly docCache = new Map<string, { mtimeMs: number; size: number; doc: ParsedDocument }>();

  constructor(root: string, opts: VaultOptions = {}) {
    this.root = path.resolve(root);
    this.onWrite = opts.onWrite;
    this.onRemove = opts.onRemove;
  }

  /** 볼트 기준 상대 경로를 절대 경로로. 볼트 밖이면 오류 */
  abs(rel: string): string {
    const p = path.resolve(this.root, rel);
    const relCheck = path.relative(this.root, p);
    if (relCheck.startsWith('..') || path.isAbsolute(relCheck)) {
      throw new VaultError(`볼트 밖 경로는 쓸 수 없음: ${rel}`);
    }
    return p;
  }

  toRel(absPath: string): string {
    return path.relative(this.root, absPath).split(path.sep).join('/');
  }

  async read(rel: string): Promise<string | null> {
    try {
      return await fs.readFile(this.abs(rel), 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw e;
    }
  }

  async readDoc(rel: string): Promise<ParsedDocument | null> {
    let st: { mtimeMs: number; size: number };
    try {
      st = await fs.stat(this.abs(rel));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
        this.docCache.delete(rel);
        return null;
      }
      throw e;
    }
    const hit = this.docCache.get(rel);
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.doc;
    const content = await this.read(rel);
    if (content === null) {
      this.docCache.delete(rel);
      return null;
    }
    const doc = parseDocument(stripBom(content), rel);
    this.docCache.set(rel, { mtimeMs: st.mtimeMs, size: st.size, doc });
    return doc;
  }

  /** 임시 파일에 쓴 뒤 rename. Windows에서 다른 프로그램이 잠깐 잡고 있으면 몇 번 재시도 */
  async writeAtomic(rel: string, content: string): Promise<void> {
    const target = this.abs(rel);
    await fs.mkdir(path.dirname(target), { recursive: true });
    const tmp = path.join(path.dirname(target), `.${path.basename(target)}.${randomBytes(4).toString('hex')}.tmp`);
    await fs.writeFile(tmp, content, 'utf8');
    let lastErr: unknown;
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        await fs.rename(tmp, target);
        this.docCache.delete(rel);
        this.onWrite?.(rel, content);
        return;
      } catch (e) {
        lastErr = e;
        const code = (e as NodeJS.ErrnoException).code;
        if (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES') break;
        await new Promise((r) => setTimeout(r, 50 * (attempt + 1)));
      }
    }
    await fs.rm(tmp, { force: true });
    throw lastErr;
  }

  /** 파일 지우기 (없으면 아무것도 안 함) */
  async remove(rel: string): Promise<void> {
    await fs.rm(this.abs(rel), { force: true });
    this.docCache.delete(rel);
    this.onRemove?.(rel);
  }

  /**
   * 파일을 수정 직전에 다시 읽고, fn이 돌려준 줄로 저장한다.
   * fn이 null을 돌려주면 저장하지 않는다. 파일이 없으면 기본 내용으로 만든 뒤 적용한다.
   */
  async modify(rel: string, fn: (doc: ParsedDocument) => string[] | null): Promise<ParsedDocument> {
    const existing = await this.read(rel);
    const content = existing === null ? initialContent(rel) : stripBom(existing);
    const doc = parseDocument(content, rel);
    const lines = fn(doc);
    if (lines === null) return doc;
    const next = joinLines(lines, doc.eol);
    if (next !== content || existing === null) await this.writeAtomic(rel, next);
    return parseDocument(next, rel);
  }

  /** 볼트 안의 노트 파일 목록 (Daily, Monthly, Yearly, Inbox) */
  async listNotes(): Promise<string[]> {
    const out: string[] = [];
    for (const dir of [DAILY_DIR, MONTHLY_DIR, YEARLY_DIR]) {
      out.push(...(await this.listDir(dir)).map((f) => `${dir}/${f}`));
    }
    if ((await this.read(INBOX_FILE)) !== null) out.push(INBOX_FILE);
    return out;
  }

  /** 로드맵 섹션 파일 목록 (`_`로 시작하는 특수 파일 제외) */
  async listRoadmap(): Promise<string[]> {
    return (await this.listDir(ROADMAP_DIR)).filter((f) => !f.startsWith('_')).map((f) => `${ROADMAP_DIR}/${f}`);
  }

  /** 통째로 동기화하는 파일 (Roadmap 폴더의 md 전부, `_` 특수 파일 포함) */
  async listWholeFiles(): Promise<string[]> {
    return (await this.listDir(ROADMAP_DIR)).map((f) => `${ROADMAP_DIR}/${f}`).filter(isWholeFile);
  }

  /** 로드맵 섹션 + 루틴 파일 (있는 것만) */
  async roadmapDocs(): Promise<ParsedDocument[]> {
    const files = [...(await this.listRoadmap()), EVERYDAY_FILE];
    const docs = await Promise.all(files.map((f) => this.readDoc(f)));
    return docs.filter((d): d is ParsedDocument => d !== null);
  }

  /** Daily 파일의 날짜 목록 (정렬됨). from/to는 포함 범위 */
  async listDailyDates(from?: string, to?: string): Promise<string[]> {
    return (await this.listDir(DAILY_DIR))
      .map((f) => /^(\d{4}-\d{2}-\d{2})\.md$/.exec(f)?.[1])
      .filter((d): d is string => !!d && (!from || d >= from) && (!to || d <= to))
      .sort();
  }

  private async listDir(dir: string): Promise<string[]> {
    try {
      const entries = await fs.readdir(this.abs(dir), { withFileTypes: true });
      return entries.filter((e) => e.isFile() && e.name.endsWith('.md') && !e.name.startsWith('.')).map((e) => e.name);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw e;
    }
  }

  async allDocs(): Promise<ParsedDocument[]> {
    const files = await this.listNotes();
    const docs = await Promise.all(files.map((f) => this.readDoc(f)));
    return docs.filter((d): d is ParsedDocument => d !== null);
  }

  /** 노트 + 로드맵. ID 찾기·발급용 (조회 화면은 allDocs만 본다) */
  async everyDoc(): Promise<ParsedDocument[]> {
    const [notes, roadmap] = await Promise.all([this.allDocs(), this.roadmapDocs()]);
    return [...notes, ...roadmap];
  }

  async allIds(): Promise<Set<string>> {
    const ids = new Set<string>();
    for (const doc of await this.everyDoc()) for (const it of doc.items) if (it.id) ids.add(it.id);
    return ids;
  }

  /**
   * 가상 루틴 항목(`routine:<ID>@<날짜>`)을 그날 Daily에 실제 줄로 쓴다 (vault-format "Every Day" 실체화).
   * 이미 그날 줄이 있으면 그것을 돌려준다. 루틴이 없으면 null.
   */
  async materializeRoutine(id: string, date: string): Promise<{ doc: ParsedDocument; item: Item } | null> {
    const t = routineTemplates(await this.readDoc(EVERYDAY_FILE)).find((x) => x.id === id);
    if (!t) return null;
    const file = dailyPath(date);
    const cur = await this.readDoc(file);
    const existing = cur?.items.find((i) => i.origin === id && i.parentLine === undefined);
    if (cur && existing) return { doc: cur, item: existing };
    const newId = generateId(await this.allIds());
    const doc = await this.modify(file, (d) => appendToSection(d, TASK_SECTION, [routineLine(t, newId)], { before: MEMO_SECTION }));
    const item = doc.items.find((i) => i.id === newId);
    return item ? { doc, item } : null;
  }

  /**
   * ref로 항목 찾기. ref는 🆔 값 또는 `파일#L줄번호`(1부터).
   */
  async findItem(ref: string): Promise<{ doc: ParsedDocument; item: Item } | null> {
    const vr = parseRoutineRef(ref);
    if (vr) return this.materializeRoutine(vr.id, vr.date);
    const lm = /^(.+\.md)#L(\d+)$/.exec(ref);
    if (lm) {
      const doc = await this.readDoc(lm[1] ?? '');
      const line = Number(lm[2]) - 1;
      const item = doc?.items.find((i) => i.line === line);
      return doc && item ? { doc, item } : null;
    }
    for (const doc of await this.everyDoc()) {
      const item = doc.items.find((i) => i.id === ref);
      if (item) return { doc, item };
    }
    return null;
  }
}

function stripBom(s: string): string {
  return s.charCodeAt(0) === 0xfeff ? s.slice(1) : s;
}
