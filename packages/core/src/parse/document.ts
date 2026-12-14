import YAML from 'yaml';
import type { Item, NoteType } from '../model.js';
import { parseLine } from './line.js';
import { readMemo } from '../memo.js';
import { parseHeadingTitle, parseMeta, type HeadingMeta, type HeadingTitle } from '../roadmap-format.js';

/** 항목을 읽는 섹션. 그 밖의 섹션(메모 등)은 보존만 한다 */
export const ITEM_SECTIONS = ['할 일', '일정', '목표'] as const;
export const TASK_SECTION = '할 일';
export const GOAL_SECTION = '목표';
export const MEMO_SECTION = '메모';

/** 로드맵 파일의 제목 (`##` 대제목, `###` 이하 소제목) */
export interface Heading {
  level: 2 | 3;
  line: number;
  title: HeadingTitle;
  meta: HeadingMeta;
  /** 설정 줄(`>`) 범위 [start, end). 없으면 start === end === line + 1 */
  metaRange: [number, number];
  /** 소제목이면 속한 대제목 줄 번호 */
  parentLine?: number;
}

export interface Section {
  title: string;
  /** 제목 줄 번호. 제목 없는 맨 앞 부분이면 -1 */
  headingLine: number;
  /** 본문 첫 줄 */
  start: number;
  /** 본문 끝 (다음 제목 줄 또는 파일 끝, 미포함) */
  end: number;
}

export interface ParsedDocument {
  file: string;
  type: NoteType;
  /** 날짜 계열 파일의 날짜 키 (YYYY-MM-DD / YYYY-MM / YYYY) */
  key?: string;
  eol: '\n' | '\r\n';
  lines: string[];
  frontmatter: Record<string, unknown>;
  /** frontmatter 범위 [시작 `---`, 끝 `---`] 줄 번호. 없으면 undefined */
  frontmatterRange?: [number, number];
  sections: Section[];
  items: Item[];
  /** Roadmap 파일만. 그 밖에는 빈 배열 */
  headings: Heading[];
}

const DAILY_RE = /^Daily\/(\d{4}-\d{2}-\d{2})\.md$/;
const MONTHLY_RE = /^Monthly\/(\d{4}-\d{2})\.md$/;
const YEARLY_RE = /^Yearly\/(\d{4})\.md$/;

export function classifyPath(file: string): { type: NoteType; key?: string } {
  let m: RegExpExecArray | null;
  if ((m = DAILY_RE.exec(file))) return { type: 'daily', key: m[1] };
  if ((m = MONTHLY_RE.exec(file))) return { type: 'monthly', key: m[1] };
  if ((m = YEARLY_RE.exec(file))) return { type: 'yearly', key: m[1] };
  if (file === 'Inbox.md') return { type: 'inbox' };
  if (file === 'Roadmap/_categories.md') return { type: 'categories' };
  if (file === 'Roadmap/_everyday.md') return { type: 'everyday' };
  if ((m = /^Roadmap\/([^/_.][^/]*)\.md$/.exec(file))) return { type: 'roadmap', key: m[1] };
  return { type: 'other' };
}

export function splitLines(content: string): { lines: string[]; eol: '\n' | '\r\n' } {
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  return { lines: content.split(/\r?\n/), eol };
}

function parseFrontmatter(lines: string[]): { data: Record<string, unknown>; range?: [number, number] } {
  if (lines[0]?.trim() !== '---') return { data: {} };
  for (let i = 1; i < lines.length; i++) {
    if (lines[i]?.trim() === '---') {
      const raw = lines.slice(1, i).join('\n');
      let data: Record<string, unknown> = {};
      try {
        const parsed: unknown = YAML.parse(raw, { schema: 'core' });
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          data = parsed as Record<string, unknown>;
        }
      } catch {
        // 깨진 frontmatter는 빈 값으로 보고 원문은 그대로 둔다
      }
      return { data, range: [0, i] };
    }
  }
  return { data: {} };
}

/** 코드 블록 안의 줄은 제목·항목으로 읽지 않는다 */
function codeBlockMask(lines: string[], from: number): boolean[] {
  const mask = new Array<boolean>(lines.length).fill(false);
  let inFence = false;
  for (let i = from; i < lines.length; i++) {
    const l = lines[i] ?? '';
    if (/^\s*(```|~~~)/.test(l)) {
      mask[i] = true;
      inFence = !inFence;
      continue;
    }
    mask[i] = inFence;
  }
  return mask;
}

export function parseDocument(content: string, file: string): ParsedDocument {
  const { lines, eol } = splitLines(content);
  const { type, key } = classifyPath(file);
  const fm = parseFrontmatter(lines);
  const bodyStart = fm.range ? fm.range[1] + 1 : 0;
  const inCode = codeBlockMask(lines, bodyStart);

  const sections: Section[] = [];
  let current: Section = { title: '', headingLine: -1, start: bodyStart, end: lines.length };
  for (let i = bodyStart; i < lines.length; i++) {
    if (inCode[i]) continue;
    const m = /^##\s+(.+?)\s*#*\s*$/.exec(lines[i] ?? '');
    if (m && !/^###/.test(lines[i] ?? '')) {
      current.end = i;
      sections.push(current);
      current = { title: m[1] ?? '', headingLine: i, start: i + 1, end: lines.length };
    }
  }
  sections.push(current);

  // 로드맵 계열 파일은 제목이 자유라서 모든 섹션의 목록 줄을 항목으로 읽는다
  const freeSections = type === 'roadmap' || type === 'everyday' || type === 'categories';
  const headings: Heading[] = [];
  const headingAt = new Map<number, Heading>();
  if (type === 'roadmap') {
    let top: Heading | undefined;
    for (let i = bodyStart; i < lines.length; i++) {
      if (inCode[i]) continue;
      const hm = /^(#{2,6})\s+(.+?)\s*$/.exec(lines[i] ?? '');
      if (!hm) continue;
      const level = hm[1]!.length === 2 ? 2 : 3;
      let e = i + 1;
      while (e < lines.length && !inCode[e] && /^\s*>/.test(lines[e] ?? '')) e++;
      const h: Heading = { level, line: i, title: parseHeadingTitle(hm[2]!), meta: parseMeta(lines.slice(i + 1, e)), metaRange: [i + 1, e] };
      if (level === 2) top = h;
      else if (top) h.parentLine = top.line;
      headings.push(h);
      headingAt.set(i, h);
    }
  }

  const items: Item[] = [];
  for (const sec of sections) {
    const isItemSection = freeSections || (ITEM_SECTIONS as readonly string[]).includes(sec.title);
    if (!isItemSection) continue;
    const legacyEvents = sec.title === '일정';
    const stack: { indent: number; line: number }[] = [];
    let near: number | undefined = sec.headingLine >= 0 && headingAt.has(sec.headingLine) ? sec.headingLine : undefined;
    for (let i = sec.start; i < sec.end; i++) {
      if (inCode[i]) continue;
      if (headingAt.has(i)) {
        near = i;
        stack.length = 0;
        continue;
      }
      const raw = lines[i] ?? '';
      const parsed = parseLine(raw);
      if (!parsed) continue;
      if (legacyEvents && parsed.kind === 'note') {
        // 예전 `## 일정`의 시간 없는 줄은 종일 일정으로 본다
        parsed.kind = 'allday';
      }
      const indent = parsed.indent.replace(/\t/g, '    ').length;
      while (stack.length && (stack[stack.length - 1]?.indent ?? 0) >= indent) stack.pop();
      const parent = stack[stack.length - 1];
      const item: Item = {
        ...parsed,
        file,
        line: i,
        section: sec.title,
        raw,
        ref: parsed.id ?? `${file}#L${i + 1}`,
      };
      if (parent) item.parentLine = parent.line;
      if (type === 'daily' && key) item.fileDate = key;
      if (near !== undefined) item.headingLine = near;
      const memo = readMemo(lines, item);
      if (memo) item.memo = memo;
      items.push(item);
      stack.push({ indent, line: i });
    }
  }

  const doc: ParsedDocument = {
    file,
    type,
    eol,
    lines,
    frontmatter: fm.data,
    sections,
    items,
    headings,
  };
  if (key) doc.key = key;
  if (fm.range) doc.frontmatterRange = fm.range;
  return doc;
}

/** 항목과 그 하위 항목들이 차지하는 줄 범위 [start, end) */
export function itemBlock(doc: ParsedDocument, item: Item): [number, number] {
  const baseIndent = item.indent.replace(/\t/g, '    ').length;
  const sec = doc.sections.find((s) => s.title === item.section && item.line >= s.start && item.line < s.end);
  const limit = sec ? sec.end : doc.lines.length;
  let end = item.line + 1;
  while (end < limit) {
    const l = doc.lines[end] ?? '';
    if (l.trim() === '') break;
    const ind = (/^\s*/.exec(l)?.[0] ?? '').replace(/\t/g, '    ').length;
    if (ind <= baseIndent) break;
    end++;
  }
  return [item.line, end];
}

export function getHeadline(doc: ParsedDocument): string | undefined {
  const h = doc.frontmatter['headline'];
  return typeof h === 'string' && h.trim() ? h.trim() : undefined;
}
