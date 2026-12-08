import type { Item, ParsedLine } from './model.js';
import { addDays, isDateString, isMonthString, toDateString } from './dates.js';
import { generateId } from './ids.js';
import { formatLine, parseLine } from './parse/line.js';
import { MEMO_SECTION, TASK_SECTION, type Heading, type ParsedDocument } from './parse/document.js';
import { appendToSection, replaceLines, setFrontmatterField } from './write/edit.js';
import { CATEGORIES_FILE, EVERYDAY_FILE, Vault, VaultError, dailyPath, roadmapPath } from './vault.js';
import { completeTask, deleteTask, moveTask, mutateItem } from './ops.js';
import { isSkipped, routineRef, routineTemplates } from './routines.js';
import {
  cadenceAllows,
  fillCategoryColors,
  formatCategoryLine,
  formatHeadingTitle,
  formatMeta,
  normalizeColor,
  normalizeTag,
  parseCadence,
  parseCategoryLine,
  type Cadence,
  type Category,
  type HeadingMeta,
  type HeadingTitle,
} from './roadmap-format.js';

/**
 * 로드맵(Roadmap/), 카테고리, Every Day 루틴. 형식은 docs/vault-format.md.
 * 쓰기는 ops.ts와 같이 Vault.modify(다시 읽기 → 바뀐 줄만 → 원자적 쓰기)를 거친다.
 */

export type SectionKind = 'study' | 'workout' | 'list';
export type SectionStatus = 'active' | 'paused' | 'someday';

/** 화면용 항목: 색을 정하는 태그(상속 반영)를 붙인 것 */
export type RoadmapEntry = Item & { tag?: string };

export interface RoadmapHeadingView {
  line: number;
  level: 2 | 3;
  name: string;
  tags: string[];
  /** 상속 반영한 태그 */
  tag?: string;
  target?: string;
  paused: boolean;
  meta: HeadingMeta;
  /** 이 제목 바로 아래 항목 (소제목 아래 것은 children 쪽) */
  items: RoadmapEntry[];
  children: RoadmapHeadingView[];
  /** 하위 제목까지 포함한 최상위 할 일 수 */
  done: number;
  total: number;
}

export interface RoadmapSectionView {
  file: string;
  name: string;
  kind: SectionKind;
  tags: string[];
  tag?: string;
  order?: number;
  status: SectionStatus;
  /** 제목 없이 맨 앞에 있는 항목 */
  items: RoadmapEntry[];
  headings: RoadmapHeadingView[];
  done: number;
  total: number;
}

export interface RoadmapView {
  categories: Category[];
  sections: RoadmapSectionView[];
  everyday: RoadmapEntry[];
}

function fail(msg: string): never {
  throw new VaultError(msg);
}

const KINDS: SectionKind[] = ['study', 'workout', 'list'];
const STATUSES: SectionStatus[] = ['active', 'paused', 'someday'];

function checkSectionName(name: string): string {
  const n = name.replace(/\s+/g, ' ').trim();
  if (!n) fail('섹션 이름이 비어 있음');
  if (/[\\/:*?"<>|]/.test(n) || n.startsWith('_') || n.startsWith('.')) fail(`섹션 이름에 쓸 수 없는 글자가 있음: ${name}`);
  return n;
}

function cleanText(text: string): string {
  const t = text.replace(/[\r\n]+/g, ' ').trim();
  if (!t) fail('내용이 비어 있음');
  return t;
}

function tagOrFail(tag: string): string {
  return normalizeTag(tag) ?? fail(`태그 형식이 잘못됨 (글자·숫자·_·- 만): ${tag}`);
}

// ── 읽기 ──

function fmTags(doc: ParsedDocument): string[] {
  const t = doc.frontmatter['tags'];
  const list = Array.isArray(t) ? t : typeof t === 'string' ? t.split(/[\s,]+/) : [];
  return list.map((x) => normalizeTag(String(x))).filter((x): x is string => !!x);
}

function fmKind(doc: ParsedDocument): SectionKind {
  const k = doc.frontmatter['kind'];
  return KINDS.includes(k as SectionKind) ? (k as SectionKind) : 'list';
}

function fmStatus(doc: ParsedDocument): SectionStatus {
  const k = doc.frontmatter['status'];
  return STATUSES.includes(k as SectionStatus) ? (k as SectionStatus) : 'active';
}

export function sectionName(file: string): string {
  return file.replace(/^Roadmap\//, '').replace(/\.md$/, '');
}

/** 항목 색을 정하는 태그: 자기 → 부모 할 일 → 소제목 → 대제목 → 섹션 (vault-format "색이 정해지는 순서") */
export function resolveTag(doc: ParsedDocument, item: Item): string | undefined {
  for (let x: Item | undefined = item; x; ) {
    const t = x.tags.map((s) => normalizeTag(s)).find(Boolean);
    if (t) return t;
    const pl: number | undefined = x.parentLine;
    x = pl === undefined ? undefined : doc.items.find((i) => i.line === pl);
  }
  return headingTag(doc, item.headingLine) ?? fmTags(doc)[0];
}

function headingTag(doc: ParsedDocument, line: number | undefined): string | undefined {
  for (let h = doc.headings.find((x) => x.line === line); h; h = doc.headings.find((x) => x.line === h!.parentLine)) {
    if (h.title.tags[0]) return h.title.tags[0];
    if (h.parentLine === undefined) break;
  }
  return undefined;
}

function entry(doc: ParsedDocument, item: Item): RoadmapEntry {
  const tag = resolveTag(doc, item);
  return tag ? { ...item, tag } : { ...item };
}

const countable = (i: Item) => i.kind === 'task' && i.parentLine === undefined;

export function readCategories(doc: ParsedDocument | null): Category[] {
  if (!doc) return [];
  const seen = new Set<string>();
  const out: Category[] = [];
  for (const l of doc.lines) {
    const c = parseCategoryLine(l);
    if (c && !seen.has(c.tag)) {
      seen.add(c.tag);
      out.push(c);
    }
  }
  return fillCategoryColors(out);
}

export function sectionView(doc: ParsedDocument): RoadmapSectionView {
  const entries = doc.items.map((i) => entry(doc, i));
  const byHeading = new Map<number | undefined, RoadmapEntry[]>();
  for (const e of entries) {
    const g = byHeading.get(e.headingLine);
    if (g) g.push(e);
    else byHeading.set(e.headingLine, [e]);
  }
  const views = new Map<number, RoadmapHeadingView>();
  const top: RoadmapHeadingView[] = [];
  for (const h of doc.headings) {
    const items = byHeading.get(h.line) ?? [];
    const v: RoadmapHeadingView = {
      line: h.line,
      level: h.level,
      name: h.title.name,
      tags: h.title.tags,
      paused: h.title.paused,
      meta: h.meta,
      items,
      children: [],
      done: items.filter((i) => countable(i) && i.done).length,
      total: items.filter(countable).length,
    };
    const tag = headingTag(doc, h.line) ?? fmTags(doc)[0];
    if (tag) v.tag = tag;
    if (h.title.target) v.target = h.title.target;
    views.set(h.line, v);
    const parent = h.parentLine !== undefined ? views.get(h.parentLine) : undefined;
    if (parent) {
      parent.children.push(v);
      parent.done += v.done;
      parent.total += v.total;
    } else top.push(v);
  }
  const loose = byHeading.get(undefined) ?? [];
  const tags = fmTags(doc);
  const view: RoadmapSectionView = {
    file: doc.file,
    name: sectionName(doc.file),
    kind: fmKind(doc),
    tags,
    status: fmStatus(doc),
    items: loose,
    headings: top,
    done: loose.filter((i) => countable(i) && i.done).length + top.reduce((n, h) => n + h.done, 0),
    total: loose.filter(countable).length + top.reduce((n, h) => n + h.total, 0),
  };
  if (tags[0]) view.tag = tags[0];
  const order = doc.frontmatter['order'];
  if (typeof order === 'number') view.order = order;
  return view;
}

export async function getRoadmap(vault: Vault): Promise<RoadmapView> {
  const [catDoc, files, everyDoc] = await Promise.all([vault.readDoc(CATEGORIES_FILE), vault.listRoadmap(), vault.readDoc(EVERYDAY_FILE)]);
  const docs = (await Promise.all(files.map((f) => vault.readDoc(f)))).filter((d): d is ParsedDocument => d !== null);
  const sections = docs
    .map(sectionView)
    .sort((a, b) => (a.order ?? Infinity) - (b.order ?? Infinity) || a.name.localeCompare(b.name, 'ko'));
  return {
    categories: readCategories(catDoc),
    sections,
    everyday: everyDoc ? everyDoc.items.filter((i) => i.parentLine === undefined).map((i) => entry(everyDoc, i)) : [],
  };
}

// ── 카테고리 ──

export interface CategoryInput {
  name?: string;
  tag: string;
  color?: string;
}

function toCategory(c: CategoryInput, keep?: Category): Category {
  const tag = tagOrFail(c.tag);
  const color = c.color ? (normalizeColor(c.color) ?? fail(`색 형식이 잘못됨 (#rrggbb): ${c.color}`)) : (keep?.color ?? '');
  const name = c.name?.replace(/\s+/g, ' ').trim() || keep?.name || tag;
  return { name, tag, color };
}

/** 카테고리 목록 줄만 교체한다 (다른 줄은 보존). 목록 첫 줄 자리에 넣는다 */
async function writeCategories(vault: Vault, cats: Category[]): Promise<Category[]> {
  const filled = fillCategoryColors(cats);
  const doc = await vault.modify(CATEGORIES_FILE, (d) => {
    const listAt = d.lines.map((l, i) => (parseCategoryLine(l) ? i : -1)).filter((i) => i >= 0);
    const lines = filled.map(formatCategoryLine);
    if (!listAt.length) {
      const out = [...d.lines];
      while (out.length && out[out.length - 1]!.trim() === '') out.pop();
      return [...out, ...lines, ''];
    }
    const drop = new Set(listAt);
    const out: string[] = [];
    d.lines.forEach((l, i) => {
      if (i === listAt[0]) out.push(...lines);
      if (!drop.has(i)) out.push(l);
    });
    return out;
  });
  return readCategories(doc);
}

/** 카테고리 목록을 통째로 정한다. 같은 태그의 기존 색·이름은 입력에 없으면 유지 */
export async function setCategories(vault: Vault, input: CategoryInput[]): Promise<Category[]> {
  const old = readCategories(await vault.readDoc(CATEGORIES_FILE));
  const seen = new Set<string>();
  const cats: Category[] = [];
  for (const c of input) {
    const cat = toCategory(c, old.find((o) => o.tag === normalizeTag(c.tag)));
    if (seen.has(cat.tag)) fail(`태그가 겹침: #${cat.tag}`);
    seen.add(cat.tag);
    cats.push(cat);
  }
  return writeCategories(vault, cats);
}

/** 카테고리 하나 추가·수정 (있으면 바꾸고 없으면 끝에 추가) */
export async function upsertCategory(vault: Vault, input: CategoryInput & { renameTo?: string }): Promise<Category[]> {
  const old = readCategories(await vault.readDoc(CATEGORIES_FILE));
  const tag = tagOrFail(input.tag);
  const i = old.findIndex((c) => c.tag === tag);
  const next = toCategory(input, old[i]);
  if (input.renameTo) next.tag = tagOrFail(input.renameTo);
  if (next.tag !== tag && old.some((c) => c.tag === next.tag)) fail(`태그가 겹침: #${next.tag}`);
  const cats = i >= 0 ? old.map((c, k) => (k === i ? next : c)) : [...old, next];
  return writeCategories(vault, cats);
}

/** 카테고리 지우기. 할 일에 붙은 #태그는 그대로 둔다 */
export async function removeCategory(vault: Vault, tag: string): Promise<Category[]> {
  const t = tagOrFail(tag);
  const old = readCategories(await vault.readDoc(CATEGORIES_FILE));
  if (!old.some((c) => c.tag === t)) fail(`카테고리를 찾지 못함: #${t}`);
  return writeCategories(vault, old.filter((c) => c.tag !== t));
}

// ── 섹션 ──

export interface SectionInput {
  name: string;
  kind?: SectionKind;
  tags?: string[];
  order?: number;
  status?: SectionStatus;
}

export async function addSection(vault: Vault, input: SectionInput): Promise<RoadmapSectionView> {
  const name = checkSectionName(input.name);
  const file = roadmapPath(name);
  if ((await vault.read(file)) !== null) fail(`이미 있는 섹션: ${name}`);
  if (input.kind && !KINDS.includes(input.kind)) fail(`kind는 ${KINDS.join('/')} 중 하나`);
  if (input.status && !STATUSES.includes(input.status)) fail(`status는 ${STATUSES.join('/')} 중 하나`);
  // 태그는 글자·숫자·_·-만이라 따옴표 없이 쓴다
  const fm = [`kind: ${input.kind ?? 'list'}`];
  if (input.tags?.length) fm.push(`tags: [${input.tags.map(tagOrFail).join(', ')}]`);
  if (input.order !== undefined) fm.push(`order: ${Number(input.order)}`);
  if (input.status && input.status !== 'active') fm.push(`status: ${input.status}`);
  await vault.writeAtomic(file, `---\n${fm.join('\n')}\n---\n`);
  return sectionView((await vault.readDoc(file)) ?? fail('파일이 사라짐'));
}

export async function updateSection(vault: Vault, name: string, patch: Omit<Partial<SectionInput>, 'name'>): Promise<RoadmapSectionView> {
  const file = await sectionFile(vault, name);
  if (patch.kind && !KINDS.includes(patch.kind)) fail(`kind는 ${KINDS.join('/')} 중 하나`);
  if (patch.status && !STATUSES.includes(patch.status)) fail(`status는 ${STATUSES.join('/')} 중 하나`);
  const tags = patch.tags?.map(tagOrFail);
  let doc = await vault.modify(file, (d) => (patch.kind ? setFrontmatterField(d, 'kind', patch.kind) : null));
  if (tags) doc = await vault.modify(file, (d) => setFrontmatterField(d, 'tags', tags.length ? tags : undefined));
  if (patch.order !== undefined) doc = await vault.modify(file, (d) => setFrontmatterField(d, 'order', patch.order));
  if (patch.status) doc = await vault.modify(file, (d) => setFrontmatterField(d, 'status', patch.status === 'active' ? undefined : patch.status));
  return sectionView(doc);
}

/** 섹션 이름 바꾸기 (파일 이름이 바뀐다). 꺼낸 할 일은 ID로 이어져 있어서 그대로 */
export async function renameSection(vault: Vault, name: string, to: string): Promise<RoadmapSectionView> {
  const file = await sectionFile(vault, name);
  const next = roadmapPath(checkSectionName(to));
  if (next === file) return sectionView((await vault.readDoc(file)) ?? fail('파일이 사라짐'));
  const content = (await vault.read(file)) ?? fail('파일이 사라짐');
  // 대소문자만 바꾸는 경우(Windows는 같은 파일)는 겹침으로 보지 않는다
  if (next.toLowerCase() !== file.toLowerCase() && (await vault.read(next)) !== null) fail(`이미 있는 섹션: ${to}`);
  // 새 파일을 먼저 쓰고 옛 파일을 지운다 (중간에 실패하면 사라지는 대신 둘 다 남는다)
  if (next.toLowerCase() === file.toLowerCase()) await vault.remove(file);
  await vault.writeAtomic(next, content);
  if (next.toLowerCase() !== file.toLowerCase()) await vault.remove(file);
  return sectionView((await vault.readDoc(next)) ?? fail('파일이 사라짐'));
}

/** 섹션 지우기 (파일째). 이미 꺼낸 할 일은 Daily에 남는다 */
export async function deleteSection(vault: Vault, name: string): Promise<void> {
  await vault.remove(await sectionFile(vault, name));
}

async function sectionFile(vault: Vault, name: string): Promise<string> {
  const file = roadmapPath(checkSectionName(name));
  if ((await vault.read(file)) !== null) return file;
  // 대소문자만 다른 이름도 찾는다
  const hit = (await vault.listRoadmap()).find((f) => sectionName(f).toLowerCase() === name.trim().toLowerCase());
  return hit ?? fail(`섹션을 찾지 못함: ${name}`);
}

// ── 제목 ──

const sameName = (a: string, b: string) => a.replace(/\s+/g, ' ').trim().toLowerCase() === b.replace(/\s+/g, ' ').trim().toLowerCase();

function findHeading(doc: ParsedDocument, heading: string, sub?: string): Heading | undefined {
  const top = doc.headings.find((h) => h.level === 2 && sameName(h.title.name, heading));
  if (!top || !sub) return top;
  return doc.headings.find((h) => h.level === 3 && h.parentLine === top.line && sameName(h.title.name, sub));
}

/** 바로 아래 내용의 끝 (다음 제목 앞, 뒤쪽 빈 줄 앞). 제목이 없으면 첫 제목 앞 */
function directEnd(doc: ParsedDocument, h: Heading | undefined): number {
  const from = h ? h.metaRange[1] : doc.frontmatterRange ? doc.frontmatterRange[1] + 1 : 0;
  const next = doc.headings.find((x) => x.line >= from);
  let end = next ? next.line : doc.lines.length;
  while (end > from && (doc.lines[end - 1] ?? '').trim() === '') end--;
  return end;
}

/** 대제목 전체(소제목 포함)의 끝 */
function blockEnd(doc: ParsedDocument, top: Heading): number {
  const next = doc.headings.find((x) => x.line > top.line && x.level === 2);
  let end = next ? next.line : doc.lines.length;
  while (end > top.line + 1 && (doc.lines[end - 1] ?? '').trim() === '') end--;
  return end;
}

export interface HeadingPatch {
  name?: string;
  tags?: string[];
  /** YYYY-MM 또는 YYYY-MM-DD, null이면 지움 */
  target?: string | null;
  paused?: boolean;
  source?: string | null;
  /** `1/day 평일` 형식, null이면 지움 */
  cadence?: string | null;
  template?: string[] | null;
  goal?: string | null;
}

function applyPatch(title: HeadingTitle, meta: HeadingMeta, p: HeadingPatch): { title: HeadingTitle; meta: HeadingMeta } {
  const t: HeadingTitle = { ...title, tags: [...title.tags] };
  const m: HeadingMeta = { ...meta, extra: [...meta.extra] };
  if (p.name !== undefined) t.name = cleanText(p.name);
  if (p.tags) t.tags = p.tags.map(tagOrFail);
  if (p.target !== undefined) {
    if (p.target === null) delete t.target;
    else if (isMonthString(p.target) || isDateString(p.target)) t.target = p.target;
    else fail(`목표 시기 형식이 잘못됨 (YYYY-MM 또는 YYYY-MM-DD): ${p.target}`);
  }
  if (p.paused !== undefined) t.paused = p.paused;
  if (p.source !== undefined) {
    if (p.source) m.source = p.source.trim();
    else delete m.source;
  }
  if (p.cadence !== undefined) {
    if (p.cadence) m.cadence = parseCadence(p.cadence) ?? fail(`꺼내기 규칙 형식이 잘못됨 (예: 1/day 평일): ${p.cadence}`);
    else delete m.cadence;
  }
  if (p.template !== undefined) {
    const list = (p.template ?? []).map((x) => x.replace(/[,\r\n]+/g, ' ').trim()).filter(Boolean);
    if (list.length) m.template = list;
    else delete m.template;
  }
  if (p.goal !== undefined) {
    if (p.goal) m.goal = p.goal.trim();
    else delete m.goal;
  }
  return { title: t, meta: m };
}

export interface AddHeadingInput extends HeadingPatch {
  section: string;
  name: string;
  /** 있으면 이 대제목 아래 소제목으로 */
  parent?: string;
}

export async function addHeading(vault: Vault, input: AddHeadingInput): Promise<RoadmapSectionView> {
  const file = await sectionFile(vault, input.section);
  const name = cleanText(input.name);
  const doc = await vault.modify(file, (d) => {
    const top = input.parent ? findHeading(d, input.parent) : undefined;
    if (input.parent && !top) fail(`대제목을 찾지 못함: ${input.parent}`);
    if (top ? findHeading(d, input.parent!, name) : findHeading(d, name)) fail(`이미 있는 제목: ${name}`);
    const { title, meta } = applyPatch({ name, tags: [], paused: false }, { extra: [] }, { ...input, name });
    const block = [formatHeadingTitle(top ? 3 : 2, title), ...formatMeta(meta)];
    if (top) {
      const at = blockEnd(d, top);
      return replaceLines(d.lines, at, at, block);
    }
    const out = [...d.lines];
    while (out.length && out[out.length - 1]!.trim() === '') out.pop();
    const fmEnd = d.frontmatterRange ? d.frontmatterRange[1] + 1 : 0;
    if (out.length > fmEnd) out.push('');
    return [...out, ...block, ''];
  });
  return sectionView(doc);
}

export async function updateHeading(
  vault: Vault,
  section: string,
  heading: string,
  sub: string | undefined,
  patch: HeadingPatch,
): Promise<RoadmapSectionView> {
  const file = await sectionFile(vault, section);
  const doc = await vault.modify(file, (d) => {
    const h = findHeading(d, heading, sub) ?? fail(`제목을 찾지 못함: ${sub ? `${heading} > ${sub}` : heading}`);
    const { title, meta } = applyPatch(h.title, h.meta, patch);
    const block = [formatHeadingTitle(h.level, title), ...formatMeta(meta)];
    const old = d.lines.slice(h.line, h.metaRange[1]);
    // 설정 줄이 바뀌지 않았으면 원래 줄(여러 줄로 나눠 쓴 것 등)을 그대로 둔다
    const sameMeta = JSON.stringify(meta) === JSON.stringify(h.meta);
    const next = sameMeta ? [block[0]!, ...old.slice(1)] : block;
    return next.join('\n') === old.join('\n') ? null : replaceLines(d.lines, h.line, h.metaRange[1], next);
  });
  return sectionView(doc);
}

// ── 항목 ──

export interface RoadmapItemInput {
  text: string;
  /** 하위 할 일 */
  children?: string[];
}

export interface AddRoadmapItemsInput {
  section: string;
  heading?: string;
  subheading?: string;
  items: (string | RoadmapItemInput)[];
  /** 섹션·제목이 없으면 만든다 (기본 true) */
  create?: boolean;
}

/** 여러 항목을 한 번에 넣는다. 섹션·대제목·소제목이 없으면 만든다 */
export async function addRoadmapItems(vault: Vault, input: AddRoadmapItemsInput): Promise<RoadmapEntry[]> {
  const create = input.create ?? true;
  const list = input.items.map((x) => (typeof x === 'string' ? { text: x } : x)).map((x) => ({ text: cleanText(x.text), children: (x.children ?? []).map(cleanText) }));
  if (!list.length) return [];
  if (input.subheading && !input.heading) fail('소제목만 있고 대제목이 없음');

  let file: string;
  try {
    file = await sectionFile(vault, input.section);
  } catch (e) {
    if (!create) throw e;
    file = (await addSection(vault, { name: input.section })).file;
  }
  if (input.heading && create) {
    const d = (await vault.readDoc(file)) ?? fail('파일이 사라짐');
    if (!findHeading(d, input.heading)) await addHeading(vault, { section: input.section, name: input.heading });
    if (input.subheading) {
      const d2 = (await vault.readDoc(file)) ?? fail('파일이 사라짐');
      if (!findHeading(d2, input.heading, input.subheading)) await addHeading(vault, { section: input.section, name: input.subheading, parent: input.heading });
    }
  }

  const ids = await vault.allIds();
  const made: string[] = [];
  const doc = await vault.modify(file, (d) => {
    const h = input.heading ? (findHeading(d, input.heading, input.subheading) ?? fail(`제목을 찾지 못함: ${input.heading}${input.subheading ? ` > ${input.subheading}` : ''}`)) : undefined;
    const at = directEnd(d, h);
    const lines: string[] = [];
    for (const x of list) {
      const id = generateId(ids);
      made.push(id);
      lines.push(formatLine({ kind: 'task', indent: '', bullet: '-', done: false, text: x.text, tags: [], id }));
      for (const c of x.children) lines.push(formatLine({ kind: 'task', indent: '  ', bullet: '-', done: false, text: c, tags: [], id: generateId(ids) }));
    }
    return replaceLines(d.lines, at, at, lines);
  });
  return made.map((id) => entry(doc, doc.items.find((i) => i.id === id)!));
}

/** 할 일들에 태그 붙이기·떼기 (어느 파일이든) */
export async function tagItems(vault: Vault, refs: string[], tag: string, remove = false): Promise<Item[]> {
  const t = tagOrFail(tag);
  const re = new RegExp(`(^|\\s)#${t.replace(/[-]/g, '\\-')}(?=\\s|$)`, 'giu');
  const out: Item[] = [];
  for (const ref of refs) {
    out.push(
      await mutateItem(vault, ref, (p) => {
        const has = p.tags.some((x) => x.toLowerCase() === t);
        if (remove) p.text = p.text.replace(re, '$1').replace(/\s+/g, ' ').trim();
        else if (!has) p.text = `${p.text} #${t}`;
        return p;
      }),
    );
  }
  return out;
}

// ── Every Day ──

/** 루틴 추가. fromRef가 있으면 그 항목의 내용·태그를 복사한다 */
export async function addEveryday(vault: Vault, input: { text?: string; fromRef?: string }, today = toDateString(new Date())): Promise<RoadmapEntry> {
  let text: string;
  let origin: string | undefined;
  const every = await vault.readDoc(EVERYDAY_FILE);
  const templates = routineTemplates(every);
  if (input.fromRef) {
    const found = (await vault.findItem(input.fromRef)) ?? fail(`항목을 찾지 못함: ${input.fromRef}`);
    // 이미 루틴인 것(틀·그날 루틴 항목)이나 이미 루틴으로 만든 할 일이면 새로 만들지 않고 그 루틴을 돌려준다
    const same = templates.find((t) => t.id === found.item.id || t.id === found.item.origin || (!!found.item.id && t.origin === found.item.id));
    if (same) return entry(every!, same);
    text = withTag(found.item.text, found.item.tags, found.doc.type === 'roadmap' ? resolveTag(found.doc, found.item) : undefined);
    // 원본 ID를 남겨 두면 같은 할 일을 다시 놓아도 루틴이 늘지 않는다
    origin = found.item.id ?? (await mutateItem(vault, found.item.ref, (x) => x)).id;
  } else text = cleanText(input.text ?? '');
  const id = generateId(await vault.allIds());
  // 내용 앞의 시간(07:00 …)도 읽는다. 만든 날(➕)부터 모든 날에 나온다
  const parsed = parseLine(`- [ ] ${text}`);
  const p: ParsedLine = { kind: 'task', indent: '', bullet: '-', done: false, text: parsed?.text || text, tags: [], created: today, id };
  if (parsed?.time) p.time = parsed.time;
  if (origin) p.origin = origin;
  const line = formatLine(p);
  const doc = await vault.modify(EVERYDAY_FILE, (d) => {
    const out = [...d.lines];
    while (out.length && out[out.length - 1]!.trim() === '') out.pop();
    return [...out, line, ''];
  });
  const it = doc.items.find((i) => i.id === id) ?? fail('추가한 루틴을 찾지 못함');
  return entry(doc, it);
}

function withTag(text: string, own: string[], tag: string | undefined): string {
  return tag && !own.some((x) => x.toLowerCase() === tag) ? `${text} #${tag}` : text;
}

export interface RoutineView extends RoadmapEntry {
  /** 그날 완료했는지 (그날 항목 기준) */
  doneToday: boolean;
  /** 그날 항목의 ref (없으면 가상 항목 ref) */
  instanceRef: string;
}

/** 루틴 ID 목록 (📌가 이 안에 있으면 루틴 항목) */
export async function routineIds(vault: Vault): Promise<Set<string>> {
  return new Set(routineTemplates(await vault.readDoc(EVERYDAY_FILE)).map((i) => i.id));
}

/** 루틴 틀 목록 + 그날 완료 여부 */
export async function getRoutines(vault: Vault, date: string): Promise<RoutineView[]> {
  if (!isDateString(date)) fail(`날짜 형식이 잘못됨 (YYYY-MM-DD): ${date}`);
  const [every, daily] = await Promise.all([vault.readDoc(EVERYDAY_FILE), vault.readDoc(dailyPath(date))]);
  const inst = new Map((daily?.items ?? []).filter((i) => i.origin && i.parentLine === undefined).map((i) => [i.origin!, i]));
  return routineTemplates(every).map((r) => {
    const x = inst.get(r.id);
    return { ...entry(every!, r), doneToday: !!x?.done && !isSkipped(x), instanceRef: x?.ref ?? routineRef(r.id, date) };
  });
}

/** 그날 루틴 완료/완료 취소 (그날 항목이 없으면 실체화한 뒤) */
export async function setRoutineDone(vault: Vault, id: string, date: string, done: boolean): Promise<Item> {
  if (!isDateString(date)) fail(`날짜 형식이 잘못됨 (YYYY-MM-DD): ${date}`);
  const found = (await vault.findItem(routineRef(id, date))) ?? fail(`루틴을 찾지 못함: ${id}`);
  return completeTask(vault, found.item.ref, date, done);
}

/** 루틴 지우기: 틀과, today 이후 Daily의 그 루틴 미완료 항목 (지난 날·완료 항목은 남김) */
export async function removeRoutine(vault: Vault, id: string, today = toDateString(new Date())): Promise<void> {
  await deleteTask(vault, id);
  // 틀이 없어졌으므로 아래 deleteTask는 건너뜀이 아니라 실제로 지운다
  for (const date of await vault.listDailyDates(today)) {
    const doc = await vault.readDoc(dailyPath(date));
    for (const it of (doc?.items ?? []).filter((i) => i.origin === id && i.parentLine === undefined && i.kind === 'task' && (!i.done || isSkipped(i)))) {
      if (it.id) await deleteTask(vault, it.id);
    }
  }
}

// ── 꺼내기 ──

/** 항목에 적용되는 설정: 가까운 소제목 → 대제목 */
function metaFor(doc: ParsedDocument, item: Item): { template?: string[]; cadenceHeading?: Heading } {
  const chain: Heading[] = [];
  for (let h = doc.headings.find((x) => x.line === item.headingLine); h; h = h.parentLine === undefined ? undefined : doc.headings.find((x) => x.line === h!.parentLine)) chain.push(h);
  const out: { template?: string[]; cadenceHeading?: Heading } = {};
  const tpl = chain.find((h) => h.meta.template?.length)?.meta.template;
  if (tpl) out.template = tpl;
  const ch = chain.find((h) => h.meta.cadence);
  if (ch) out.cadenceHeading = ch;
  return out;
}

/**
 * 로드맵 항목을 그날 할 일로 꺼낸다 (vault-format "꺼내기").
 * 이미 꺼낸 항목이면 꺼낸 할 일을 그날로 옮긴다.
 */
export async function pullFromRoadmap(vault: Vault, ref: string, date: string): Promise<Item> {
  if (!isDateString(date)) fail(`날짜 형식이 잘못됨 (YYYY-MM-DD): ${date}`);
  const found = (await vault.findItem(ref)) ?? fail(`항목을 찾지 못함: ${ref}`);
  if (found.doc.type !== 'roadmap') fail('로드맵 항목만 꺼낼 수 있음');
  if (found.item.kind !== 'task') fail('체크박스가 있는 할 일만 꺼낼 수 있음');
  // 원본에 ID를 확정
  const origin = found.item.id ? found.item : await mutateItem(vault, ref, (p) => p);
  const oid = origin.id!;

  if (origin.scheduled) {
    const prev = await vault.readDoc(dailyPath(origin.scheduled));
    const copy = prev?.items.find((i) => i.origin === oid);
    if (copy?.id) return moveTask(vault, copy.id, date);
  }

  const doc = (await vault.readDoc(found.doc.file)) ?? fail('파일이 사라짐');
  const it = doc.items.find((i) => i.id === oid) ?? fail('원본을 찾지 못함');
  const text = withTag(it.text, it.tags, resolveTag(doc, it));
  const ids = await vault.allIds();
  const id = generateId(ids);
  const lines = [formatLine({ kind: 'task', indent: '', bullet: '-', done: it.done, ...(it.done ? { status: 'x' } : {}), text, tags: [], origin: oid, id })];
  for (const c of metaFor(doc, it).template ?? []) lines.push(formatLine({ kind: 'task', indent: '  ', bullet: '-', done: false, text: c, tags: [], id: generateId(ids) }));
  const daily = await vault.modify(dailyPath(date), (d) => appendToSection(d, TASK_SECTION, lines, { before: MEMO_SECTION }));
  await mutateItem(vault, oid, (p) => {
    p.scheduled = date;
    return p;
  });
  return daily.items.find((i) => i.id === id) ?? fail('꺼낸 할 일을 찾지 못함');
}

export interface ScheduleInput {
  section: string;
  heading?: string;
  subheading?: string;
  /** 시작 날짜 */
  from: string;
  perDay?: number;
  /** `매일`/`평일`/`주말`/`월수금`. 없으면 제목의 꺼내기 규칙, 그것도 없으면 매일 */
  days?: string;
  /** 꺼낼 개수. 없으면 남은 것 전부 */
  count?: number;
}

/** 제목(또는 섹션) 아래 아직 안 꺼낸 할 일을 날짜에 차례로 배치한다 */
export async function scheduleFromRoadmap(vault: Vault, input: ScheduleInput): Promise<Item[]> {
  if (!isDateString(input.from)) fail(`날짜 형식이 잘못됨 (YYYY-MM-DD): ${input.from}`);
  const file = await sectionFile(vault, input.section);
  const doc = (await vault.readDoc(file)) ?? fail('파일이 사라짐');
  const h = input.heading ? (findHeading(doc, input.heading, input.subheading) ?? fail(`제목을 찾지 못함: ${input.heading}`)) : undefined;
  const cands = candidates(doc, h);
  let cadence: Cadence = { perDay: input.perDay ?? 1, days: [] };
  if (input.days) cadence = parseCadence(`${cadence.perDay}/day ${input.days}`) ?? fail(`요일 형식이 잘못됨: ${input.days}`);
  else if (h?.meta.cadence) cadence = { perDay: input.perDay ?? h.meta.cadence.perDay, days: h.meta.cadence.days };
  if (cadence.perDay < 1) fail('하루 개수는 1 이상');
  const todo = cands.slice(0, input.count ?? cands.length);
  const out: Item[] = [];
  let date = input.from;
  let n = 0;
  for (const it of todo) {
    for (let guard = 0; !cadenceAllows(cadence, date) && guard < 7; guard++) date = addDays(date, 1);
    out.push(await pullFromRoadmap(vault, it.id ?? `${it.file}#L${it.line + 1}`, date));
    if (++n >= cadence.perDay) {
      n = 0;
      date = addDays(date, 1);
    }
  }
  return out;
}

/** 제목 범위(없으면 파일 전체)의 안 꺼낸 미완료 최상위 할 일 (파일 순서) */
function candidates(doc: ParsedDocument, h: Heading | undefined): Item[] {
  const lines = new Set<number>();
  if (h) {
    lines.add(h.line);
    if (h.level === 2) for (const x of doc.headings) if (x.parentLine === h.line) lines.add(x.line);
  }
  return doc.items.filter((i) => i.kind === 'task' && !i.done && !i.scheduled && i.parentLine === undefined && (!h || (i.headingLine !== undefined && lines.has(i.headingLine))));
}

/**
 * 꺼내기 규칙(📥) 자동 실행: 진행 중인 섹션의 규칙마다, 오늘 그 규칙에서 꺼낸 할 일이 정한 수보다 적으면 채운다.
 * cap: 하루에 규칙으로 꺼낸 할 일 총량 (없으면 제한 없음). 앱이 하루 처음 열 때 한 번 부른다.
 */
export async function autoPull(vault: Vault, today: string, cap?: number): Promise<Item[]> {
  if (!isDateString(today)) fail(`날짜 형식이 잘못됨 (YYYY-MM-DD): ${today}`);
  const [daily, routines] = await Promise.all([vault.readDoc(dailyPath(today)), routineIds(vault)]);
  const pulledToday = new Set((daily?.items ?? []).filter((i) => i.origin && i.parentLine === undefined && !routines.has(i.origin)).map((i) => i.origin!));
  let total = pulledToday.size;
  const out: Item[] = [];
  for (const file of await vault.listRoadmap()) {
    const doc = await vault.readDoc(file);
    if (!doc || fmStatus(doc) !== 'active') continue;
    for (const h of doc.headings) {
      const c = h.meta.cadence;
      if (!c || !cadenceAllows(c, today) || isPaused(doc, h)) continue;
      // 이 규칙이 맡은 항목: 가장 가까운 규칙 제목이 h인 것
      const mine = doc.items.filter((i) => i.kind === 'task' && i.parentLine === undefined && metaFor(doc, i).cadenceHeading?.line === h.line);
      const have = mine.filter((i) => i.id && pulledToday.has(i.id)).length;
      let need = c.perDay - have;
      for (const it of mine) {
        if (need <= 0 || (cap !== undefined && total >= cap)) break;
        if (it.done || it.scheduled) continue;
        out.push(await pullFromRoadmap(vault, it.id ?? `${it.file}#L${it.line + 1}`, today));
        need--;
        total++;
      }
    }
  }
  return out;
}

function isPaused(doc: ParsedDocument, h: Heading): boolean {
  if (h.title.paused) return true;
  const parent = h.parentLine !== undefined ? doc.headings.find((x) => x.line === h.parentLine) : undefined;
  return !!parent?.title.paused;
}
