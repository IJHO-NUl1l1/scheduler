import { generateKeyBetween } from 'fractional-indexing';
import { generateId } from '../ids.js';
import type { Item, ParsedLine } from '../model.js';
import { ITEM_SECTIONS, MEMO_SECTION, getHeadline, parseDocument, type ParsedDocument, type Section } from '../parse/document.js';
import { formatLine, parseLine } from '../parse/line.js';
import { memoLength, memoLines, normalizeMemo } from '../memo.js';
import { INBOX_FILE, dailyPath, monthlyPath, yearlyPath } from '../vault.js';
import { ensureSection, replaceLines, setFrontmatterField } from '../write/edit.js';
import { sameValue, type ItemData, type NoteData, type Scope } from './merge.js';

/** md 파일 ↔ 서버 행 변환. 파일을 읽고 쓰지는 않는다 */

const SCOPE = { daily: 'day', monthly: 'month', yearly: 'year', inbox: 'inbox' } as const;
/** frontmatter에서 파일 이름과 같은 값을 적는 키 */
const KEY_FIELDS = ['date', 'month', 'year'];

export function docScope(doc: ParsedDocument): { scope: Scope; scope_key: string } | null {
  return doc.type in SCOPE ? { scope: SCOPE[doc.type as keyof typeof SCOPE], scope_key: doc.key ?? '' } : null;
}

/** 행이 들어갈 파일. 서버 값으로 엉뚱한 경로를 만들지 않도록 형식이 다르면 null */
export function scopePath(scope: Scope, key: string): string | null {
  if (scope === 'day' && /^\d{4}-\d{2}-\d{2}$/.test(key)) return dailyPath(key);
  if (scope === 'month' && /^\d{4}-\d{2}$/.test(key)) return monthlyPath(key);
  if (scope === 'year' && /^\d{4}$/.test(key)) return yearlyPath(key);
  return scope === 'inbox' && key === '' ? INBOX_FILE : null;
}

// ── 항목 ──

type SyncedItem = Item & { id: string };
/** 동기화하는 항목: ID가 있고 내용이 있는 줄. 아직 쓰는 중인 빈 줄은 뺀다 */
const isSynced = (i: Item): i is SyncedItem => !!i.id && !!i.text;

/**
 * 모든 항목에 겹치지 않는 🆔를 붙인다. 돌려주는 값은 바뀐 파일과 새 줄.
 * 줄을 복사해서 ID가 겹치면 docs에서 먼저 나온 것이 ID를 유지한다. taken의 ID를 쓰는 항목은 새 ID를 받는다.
 */
export function assignIds(docs: ParsedDocument[], taken: Iterable<string> = []): Map<string, string[]> {
  const all = new Set(docs.flatMap((d) => d.items.flatMap((i) => i.id ?? [])));
  const seen = new Set<string>(taken);
  const changed = new Map<string, string[]>();
  for (const doc of docs) {
    if (!docScope(doc)) continue;
    const lines = [...doc.lines];
    for (const i of doc.items) {
      if (!i.text) continue;
      if (i.id && !seen.has(i.id)) {
        seen.add(i.id);
        continue;
      }
      const id = generateId(all);
      seen.add(id);
      lines[i.line] = i.id ? i.raw.replace(/(🆔️?\s*)[A-Za-z0-9_-]+/u, `$1${id}`) : `${i.raw.trimEnd()} 🆔 ${id}`;
      changed.set(doc.file, lines);
    }
  }
  return changed;
}

/** 가장 가까운 동기화 대상 부모 */
function parentOf(doc: ParsedDocument, item: Item): SyncedItem | null {
  let p: Item | undefined = item;
  while (p && p.parentLine !== undefined) {
    const line: number = p.parentLine;
    p = doc.items.find((i) => i.line === line);
    if (p && isSynced(p)) return p;
  }
  return null;
}

const lineData = (i: ParsedLine) => ({
  // 📌(원본 ID)는 서버에 칸이 없어서 본문 뒤에 붙여 보낸다. 받은 쪽은 줄을 다시 읽을 때 기호로 읽는다
  text: i.origin ? `${i.text} 📌 ${i.origin}` : i.text,
  priority: i.priority ?? null,
  recurrence: i.recurrence ?? null,
  status: i.status ?? null,
  done_on: i.doneDate ?? null,
  due: i.due ?? null,
  scheduled: i.scheduled ?? null,
  start_date: i.startDate ?? null,
  created_on: i.created ?? null,
  kind: i.kind,
  time_start: i.time?.start ?? null,
  time_end: i.time?.end ?? null,
});

/** 파일의 항목들을 행으로. keys는 마지막 동기화 때의 정렬 키이고, 자리를 옮긴 항목만 새 키를 받는다 */
export function readItems(doc: ParsedDocument, keys: ReadonlyMap<string, string> = new Map()): ItemData[] {
  const place = docScope(doc);
  if (!place) return [];
  const rows = doc.items.filter(isSynced).map(
    (i): ItemData => ({ id: i.id, ...lineData(i), ...place, section: i.section, parent_id: parentOf(doc, i)?.id ?? null, sort_key: '', memo: i.memo ?? null }),
  );
  for (const group of groupBy(rows, (r) => `${r.section}\n${r.parent_id ?? ''}`).values()) {
    const sorted = sortKeys(group.map((r) => validKey(keys.get(r.id))));
    group.forEach((r, n) => (r.sort_key = sorted[n]!));
  }
  return rows;
}

/** 다른 프로그램이 올린 잘못된 키는 없는 것으로 보고 새로 만든다 */
function validKey(key: string | undefined): string | undefined {
  try {
    if (key) generateKeyBetween(key, null);
    return key || undefined;
  } catch {
    return undefined;
  }
}

/** 순서가 맞는 키는 최대한 그대로 두고(최장 증가 부분열) 나머지만 이웃 사이 키로 채운다 */
function sortKeys(old: (string | undefined)[]): string[] {
  const len: number[] = [];
  const prev: number[] = [];
  let best = -1;
  old.forEach((key, i) => {
    len[i] = key === undefined ? 0 : 1;
    prev[i] = -1;
    if (key === undefined) return;
    for (let j = 0; j < i; j++) {
      const k = old[j];
      if (k !== undefined && k < key && len[j]! + 1 > len[i]!) {
        len[i] = len[j]! + 1;
        prev[i] = j;
      }
    }
    if (best < 0 || len[i]! > len[best]!) best = i;
  });
  const out: (string | undefined)[] = old.map(() => undefined);
  for (let i = best; i >= 0; i = prev[i]!) out[i] = old[i];
  let last: string | null = null;
  return out.map((key, i) => (last = key ?? generateKeyBetween(last, out.slice(i + 1).find((k) => k !== undefined) ?? null)));
}

/** 항목 바로 아래 딸린 글(들여쓴, 목록이 아닌 줄). 서버에는 없으므로 항목이 다른 파일로 옮겨질 때 같이 옮긴다 */
export function itemNotes(doc: ParsedDocument): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const i of doc.items.filter(isSynced)) {
    const notes = ownNotes(i, doc.lines.slice(i.line + 1)).map((l) => l.slice(i.indent.length));
    if (notes.length) out.set(i.id, notes);
  }
  return out;
}

const indentOf = (l: string) => /^\s*/.exec(l)![0];
const width = (indent: string) => indent.replace(/\t/g, '    ').length;
const isDeeper = (l: string, indent: string) => l.trim() !== '' && width(indentOf(l)) > width(indent);

function ownNotes(item: Item, after: string[]): string[] {
  const end = after.findIndex((l) => !isDeeper(l, item.indent) || parseLine(l));
  return end < 0 ? after : after.slice(0, end);
}

/**
 * 파일의 항목이 rows와 같아지도록 고친 줄. rows는 이 파일에 있어야 할 항목 전부.
 * 바뀌지 않은 줄과 동기화하지 않는 줄은 그대로 둔다. notes는 다른 파일에서 옮겨 온 항목에 딸린 글(itemNotes).
 */
export function writeItems(doc: ParsedDocument, rows: ItemData[], notes: ReadonlyMap<string, string[]> = new Map()): string[] {
  const titles = new Set([...doc.items.filter(isSynced).map((i) => i.section), ...rows.map((r) => r.section)]);
  let cur = doc;
  for (const title of titles) {
    // 모르는 섹션에 쓴 항목은 다시 읽히지 않으므로 쓰지 않는다
    if (!(ITEM_SECTIONS as readonly string[]).includes(title)) continue;
    const lines = writeSection(cur, title, rows.filter((r) => r.section === title), notes);
    if (lines) cur = parseDocument(lines.join('\n'), doc.file);
  }
  return cur.lines;
}

interface Node {
  row: ItemData;
  parent: string | null;
}

/** 부모·정렬 키 순서로 펼친다. 부모가 없거나 서로 부모인 항목은 맨 위 단계로 올린다 */
function flatten(rows: ItemData[]): Node[] {
  const ids = new Set(rows.map((r) => r.id));
  const sorted = [...rows].sort((a, b) => cmp(a.sort_key, b.sort_key) || cmp(a.id, b.id));
  const children = groupBy(sorted, (r) => (r.parent_id && ids.has(r.parent_id) ? r.parent_id : ''));
  const out: Node[] = [];
  const done = new Set<string>();
  const walk = (row: ItemData, parent: string | null) => {
    if (done.has(row.id)) return;
    done.add(row.id);
    out.push({ row, parent });
    for (const c of children.get(row.id) ?? []) walk(c, row.id);
  };
  for (const r of children.get('') ?? []) walk(r, null);
  for (const r of sorted) walk(r, null);
  return out;
}

function writeSection(doc: ParsedDocument, title: string, rows: ItemData[], notes: ReadonlyMap<string, string[]>): string[] | null {
  const nodes = flatten(rows);
  const items = doc.items.filter(isSynced).filter((i) => i.section === title);
  const old = new Map(items.map((i) => [i.id, { item: i, parent: parentOf(doc, i)?.id ?? null }]));
  const sameLine = (n: Node) => {
    const i = old.get(n.row.id)?.item;
    return !!i && Object.entries(lineData(i)).every(([k, v]) => v === (n.row[k as keyof ItemData] ?? null));
  };
  // 메모 열이 없는 행(예전 앱이 올린 것)은 파일의 메모를 그대로 둔다
  const sameMemo = (n: Node) => n.row.memo === undefined || (old.get(n.row.id)?.item.memo ?? null) === normalizeMemo(n.row.memo);
  if (nodes.length === items.length && nodes.every((n, k) => n.row.id === items[k]!.id && n.parent === old.get(n.row.id)!.parent && sameLine(n) && sameMemo(n))) {
    return null;
  }
  if (!doc.sections.some((s) => s.title === title)) {
    doc = parseDocument(ensureSection(doc, title, { before: MEMO_SECTION }).lines.join('\n'), doc.file);
  }

  // 섹션을 [앞부분][항목 + 다음 항목 전까지의 줄]… 로 나눈다. 같은 제목의 섹션이 또 있으면 첫 섹션으로 모은다
  const keep = new Set(nodes.map((n) => n.row.id));
  const byLine = new Map(items.map((i) => [i.line, i]));
  const lead: string[] = [];
  const tails = new Map<string, string[]>();
  const sections = doc.sections.filter((s) => s.title === title);
  let into = lead;
  for (const s of sections) {
    for (let n = s.start; n < bodyEnd(doc.lines, s); n++) {
      const item = byLine.get(n);
      if (!item) into.push(doc.lines[n]!);
      else if (keep.has(item.id)) tails.set(item.id, (into = []));
      else n += ownNotes(item, doc.lines.slice(n + 1, bodyEnd(doc.lines, s))).length; // 지워진 항목: 딸린 글만 함께 지운다
    }
  }

  // 들여쓰기: 형제가 그대로면 원래대로, 바뀌었으면 첫 형제에 맞춘다
  const relative = (id: string) => {
    const o = old.get(id)!;
    const up = o.parent ? old.get(o.parent)!.item.indent.length : 0;
    return o.item.indent.slice(up) || (o.parent ? '  ' : '');
  };
  const before = groupBy(items, (i) => old.get(i.id)!.parent ?? '');
  const after = groupBy(nodes, (n) => n.parent ?? '');
  const indents = new Map<string, string>();
  const out = [...lead];
  for (const n of nodes) {
    const was = before.get(n.parent ?? '') ?? [];
    const now = after.get(n.parent ?? '')!;
    const unmoved = was.length === now.length && was.every((i, k) => i.id === now[k]!.row.id);
    const step = unmoved ? relative(n.row.id) : was[0] ? relative(was[0].id) : n.parent ? '  ' : '';
    const indent = (n.parent ? indents.get(n.parent)! : '') + step;
    indents.set(n.row.id, indent);

    const item = old.get(n.row.id)?.item;
    out.push(sameLine(n) ? indent + item!.raw.slice(item!.indent.length) : formatLine(toLine(n.row, indent, item?.bullet)));
    const tail = tails.get(n.row.id);
    if (tail) {
      // 메모가 바뀌었으면 메모 줄만 바꾸고, 뒤의 나머지 줄은 그대로
      const own = sameMemo(n) ? 0 : memoLength(tail, 0, item!.indent);
      if (!sameMemo(n)) out.push(...memoLines(n.row.memo, indent));
      out.push(...tail.slice(own).map((l) => (isDeeper(l, item!.indent) ? indent + l.slice(item!.indent.length) : l)));
    } else if (n.row.memo !== undefined) out.push(...memoLines(n.row.memo, indent));
    else out.push(...(notes.get(n.row.id) ?? []).map((l) => indent + l));
  }

  let lines = doc.lines;
  for (const s of [...sections].reverse()) lines = replaceLines(lines, s.start, bodyEnd(doc.lines, s), s === sections[0] ? out : []);
  return lines;
}

function toLine(r: ItemData, indent: string, bullet = '-'): ParsedLine {
  const task = r.kind === 'task';
  const status = r.status ?? ' ';
  const p: ParsedLine = { kind: r.kind, indent, bullet, done: task && status !== ' ', text: r.text.replace(/\s+/g, ' ').trim(), tags: [], id: r.id };
  if (task) p.status = status;
  if (r.time_start) p.time = r.time_end ? { start: r.time_start, end: r.time_end } : { start: r.time_start };
  if (r.priority) p.priority = r.priority;
  if (r.recurrence) p.recurrence = r.recurrence;
  if (r.created_on) p.created = r.created_on;
  if (r.start_date) p.startDate = r.start_date;
  if (r.scheduled) p.scheduled = r.scheduled;
  if (r.due) p.due = r.due;
  if (r.done_on) p.doneDate = r.done_on;
  return p;
}

// ── 항목이 아닌 부분 ──

const text = (lines: string[]) => lines.join('\n').replace(/^(?:[^\S\n]*\n)+/, '').trimEnd() || null;
const bodyEnd = (lines: string[], s: Section) => {
  let end = s.end;
  while (end > s.start && (lines[end - 1] ?? '').trim() === '') end--;
  return end;
};
const memoSection = (doc: ParsedDocument) => doc.sections.find((s) => s.title === MEMO_SECTION);
/** 항목·메모가 아닌 섹션. 첫 제목 앞의 글(제목 없는 섹션)도 포함 */
const extraSections = (doc: ParsedDocument) =>
  doc.sections.filter((s) => s !== memoSection(doc) && !(ITEM_SECTIONS as readonly string[]).includes(s.title));

/** 쓰는 중이라 YAML이 깨진 frontmatter는 빼고(undefined) 돌려준다. 다른 기기의 값을 지우지 않게 */
export function readNote(doc: ParsedDocument): Partial<NoteData> | null {
  const place = docScope(doc);
  if (!place) return null;
  const memo = memoSection(doc);
  const note: Partial<NoteData> = {
    ...place,
    memo: memo ? text(doc.lines.slice(memo.start, memo.end)) : null,
    extra_sections: text(extraSections(doc).flatMap((s) => doc.lines.slice(s.headingLine < 0 ? s.start : s.headingLine, bodyEnd(doc.lines, s)))),
  };
  const [from, to] = doc.frontmatterRange ?? [0, 0];
  const broken = !Object.keys(doc.frontmatter).length && doc.lines.slice(from + 1, to).some((l) => /^[^#\s]/.test(l));
  if (!broken) {
    const extra = Object.entries(doc.frontmatter).filter(([k]) => k !== 'headline' && !KEY_FIELDS.includes(k));
    note.headline = getHeadline(doc) ?? null;
    note.frontmatter_extra = extra.length ? Object.fromEntries(extra) : null;
  }
  return note;
}

/** 파일의 항목 아닌 부분이 note와 같아지도록 고친 줄. 이미 같은 부분은 건드리지 않는다 */
export function writeNote(doc: ParsedDocument, note: NoteData): string[] {
  const reparse = (lines: string[]) => parseDocument(lines.join('\n'), doc.file);
  let cur = doc;
  const now = readNote(doc) ?? {};

  if (now.headline !== undefined) {
    if (now.headline !== note.headline) cur = reparse(setFrontmatterField(cur, 'headline', note.headline ?? undefined));
    const want = note.frontmatter_extra ?? {};
    const have = now.frontmatter_extra ?? {};
    for (const key of new Set([...Object.keys(have), ...Object.keys(want)])) {
      if (!sameValue(have[key], want[key])) cur = reparse(setFrontmatterField(cur, key, want[key]));
    }
  }

  if (now.memo !== note.memo) {
    if (!memoSection(cur)) cur = reparse(ensureSection(cur, MEMO_SECTION).lines);
    const s = memoSection(cur)!;
    cur = reparse(replaceLines(cur.lines, s.start, bodyEnd(cur.lines, s), note.memo?.split('\n') ?? []));
  }

  if (now.extra_sections !== note.extra_sections) {
    // 있던 섹션 자리에 차례로 바꿔 넣고, 남는 것은 파일 끝에 붙인다
    // 앞의 빈 줄: 글이 `---`로 시작해도 frontmatter로 읽지 않게
    const src = parseDocument(`\n${note.extra_sections ?? ''}`, '');
    const parts = src.sections.map((s) => src.lines.slice(s.headingLine < 0 ? s.start : s.headingLine, bodyEnd(src.lines, s)));
    parts[0] = parts[0]!.slice(1);
    const slots = extraSections(cur);
    let lines = cur.lines;
    for (let n = slots.length - 1; n >= 0; n--) {
      const s = slots[n]!;
      lines = replaceLines(lines, s.headingLine < 0 ? s.start : s.headingLine, bodyEnd(cur.lines, s), parts[n] ?? []);
    }
    for (const part of parts.slice(slots.length)) {
      while (lines.length && lines[lines.length - 1]!.trim() === '') lines = lines.slice(0, -1);
      lines = [...lines, '', ...part, ''];
    }
    cur = reparse(lines);
  }
  return cur.lines;
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function groupBy<T>(list: T[], key: (t: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const t of list) {
    const g = out.get(key(t));
    if (g) g.push(t);
    else out.set(key(t), [t]);
  }
  return out;
}
