/**
 * 로드맵·카테고리 줄의 읽기/쓰기 (순수 함수, renderer에서도 쓴다). 형식은 docs/vault-format.md "카테고리"·"Roadmap".
 */

export interface Category {
  name: string;
  /** `#` 없이, 소문자 */
  tag: string;
  /** `#rrggbb` */
  color: string;
}

/** 색을 안 정한 카테고리에 차례로 주는 색 (밝은·어두운 바탕 모두에서 구분되는 중간 채도) */
export const CATEGORY_COLORS = ['#5b7cfa', '#8b5cf6', '#22a06b', '#f59e0b', '#e5484d', '#0ea5b7', '#d946ef', '#8a8f98'];

const TAG_RE = /^#?([\p{L}\p{N}_-]+)$/u;
const COLOR_RE = /^#?([0-9a-fA-F]{6}|[0-9a-fA-F]{3})$/;

/** `#Study` → `study`. 형식이 틀리면 null */
export function normalizeTag(tag: string): string | null {
  const m = TAG_RE.exec(tag.trim());
  return m ? m[1]!.toLowerCase() : null;
}

/** `5B7CFA`, `#abc` → `#5b7cfa`, `#aabbcc`. 형식이 틀리면 null */
export function normalizeColor(color: string): string | null {
  const m = COLOR_RE.exec(color.trim());
  if (!m) return null;
  const hex = m[1]!.toLowerCase();
  return `#${hex.length === 3 ? [...hex].map((c) => c + c).join('') : hex}`;
}

/** `- 공부 #study 🎨 #5b7cfa`. 색이 없으면 color는 빈 문자열 (나중에 기본 색을 채운다) */
export function parseCategoryLine(line: string): Category | null {
  const m = /^\s*[-*+]\s+(.*)$/.exec(line);
  if (!m) return null;
  let rest = m[1]!;
  let color = '';
  const cm = /\s*🎨️?\s*(#?[0-9a-fA-F]{3,6})\b/u.exec(rest);
  if (cm) {
    color = normalizeColor(cm[1]!) ?? '';
    rest = rest.slice(0, cm.index) + rest.slice(cm.index + cm[0].length);
  }
  const tm = /(?:^|\s)#([\p{L}\p{N}_-]+)/u.exec(rest);
  if (!tm) return null;
  const tag = tm[1]!.toLowerCase();
  const name = (rest.slice(0, tm.index) + rest.slice(tm.index + tm[0].length)).replace(/\s+/g, ' ').trim() || tm[1]!;
  return { name, tag, color };
}

export function formatCategoryLine(c: Category): string {
  return `- ${c.name} #${c.tag}${c.color ? ` 🎨 ${c.color}` : ''}`;
}

/** 색이 비어 있는 카테고리에 아직 안 쓴 기본 색을 채운다 */
export function fillCategoryColors(cats: Category[]): Category[] {
  const used = new Set(cats.map((c) => c.color).filter(Boolean));
  let n = 0;
  return cats.map((c) => {
    if (c.color) return c;
    let color = CATEGORY_COLORS.find((x) => !used.has(x));
    if (!color) color = CATEGORY_COLORS[n++ % CATEGORY_COLORS.length]!;
    used.add(color);
    return { ...c, color };
  });
}

export function categoryOf(tag: string | undefined, cats: readonly Category[]): Category | undefined {
  if (!tag) return undefined;
  const t = tag.toLowerCase();
  return cats.find((c) => c.tag === t);
}

// ── 제목 줄 ──

export interface HeadingTitle {
  name: string;
  tags: string[];
  /** `📅` 목표 시기 YYYY-MM 또는 YYYY-MM-DD */
  target?: string;
  /** `⏸` 보류 */
  paused: boolean;
}

/** `Ethernaut #programming 📅 2027-01 ⏸` (앞의 `##`는 뺀 것) */
export function parseHeadingTitle(raw: string): HeadingTitle {
  let s = raw;
  const out: HeadingTitle = { name: '', tags: [], paused: false };
  const tm = /\s*📅️?\s*(\d{4}-\d{2}(?:-\d{2})?)/u.exec(s);
  if (tm) {
    out.target = tm[1]!;
    s = s.slice(0, tm.index) + s.slice(tm.index + tm[0].length);
  }
  if (/⏸/u.test(s)) {
    out.paused = true;
    s = s.replace(/\s*⏸️?/gu, '');
  }
  s = s.replace(/(^|\s)#([\p{L}\p{N}_-]+)/gu, (_, sp: string, t: string) => {
    out.tags.push(t.toLowerCase());
    return sp;
  });
  out.name = s.replace(/\s+/g, ' ').trim();
  return out;
}

export function formatHeadingTitle(level: 2 | 3, t: HeadingTitle): string {
  const parts = ['#'.repeat(level), t.name];
  for (const tag of t.tags) parts.push(`#${tag}`);
  if (t.target) parts.push(`📅 ${t.target}`);
  if (t.paused) parts.push('⏸');
  return parts.join(' ');
}

// ── 꺼내기 규칙 ──

export interface Cadence {
  perDay: number;
  /** 0=일 … 6=토. 비어 있으면 매일 */
  days: number[];
}

const DAY_CHARS = '일월화수목금토';

/** `1/day 평일`, `2/day 월수금`, `1/day` */
export function parseCadence(s: string): Cadence | null {
  const m = /^\s*(\d+)\s*\/\s*(?:day|일)\s*(.*)$/iu.exec(s);
  if (!m) return null;
  const perDay = Number(m[1]);
  if (!perDay) return null;
  const w = (m[2] ?? '').trim();
  let days: number[] = [];
  if (!w || /^(매일|daily|everyday)$/i.test(w)) days = [];
  else if (/^(평일|weekdays?)$/i.test(w)) days = [1, 2, 3, 4, 5];
  else if (/^(주말|weekends?)$/i.test(w)) days = [0, 6];
  else {
    const set = new Set<number>();
    for (const ch of w.replace(/[\s,·]/g, '')) {
      const d = DAY_CHARS.indexOf(ch);
      if (d < 0) return null;
      set.add(d);
    }
    days = [...set].sort((a, b) => a - b);
  }
  return { perDay, days: days.length === 7 ? [] : days };
}

export function formatCadence(c: Cadence): string {
  const d = [...new Set(c.days)].sort((a, b) => a - b);
  let w = '';
  if (d.length === 0 || d.length === 7) w = '';
  else if (d.join() === '1,2,3,4,5') w = ' 평일';
  else if (d.join() === '0,6') w = ' 주말';
  else w = ` ${[...d.filter((x) => x > 0), ...d.filter((x) => x === 0)].map((x) => DAY_CHARS[x]).join('')}`;
  return `${c.perDay}/day${w}`;
}

/** date(YYYY-MM-DD)가 규칙의 요일에 들어가는지 */
export function cadenceAllows(c: Cadence, date: string): boolean {
  if (!c.days.length) return true;
  const [y, m, d] = date.split('-').map(Number);
  return c.days.includes(new Date(y!, m! - 1, d!).getDay());
}

// ── 설정 줄 (`>`) ──

export interface HeadingMeta {
  source?: string;
  cadence?: Cadence;
  template?: string[];
  goal?: string;
  /** 모르는 항목 (원문 그대로 보존) */
  extra: string[];
}

/** 제목 바로 아래 `>` 줄들 */
export function parseMeta(lines: string[]): HeadingMeta {
  const out: HeadingMeta = { extra: [] };
  for (const line of lines) {
    const body = line.replace(/^\s*>\s?/, '');
    for (const part of body.split(/\s*·\s*/u)) {
      const p = part.trim();
      if (!p) continue;
      let m: RegExpExecArray | null;
      if ((m = /^🔗️?\s*(.+)$/u.exec(p))) out.source = m[1]!.trim();
      else if ((m = /^📥️?\s*(.+)$/u.exec(p)) && parseCadence(m[1]!)) out.cadence = parseCadence(m[1]!)!;
      else if ((m = /^🧩️?\s*(.+)$/u.exec(p))) out.template = m[1]!.split(/\s*,\s*/).map((x) => x.trim()).filter(Boolean);
      else if ((m = /^🎯️?\s*([A-Za-z0-9_-]+)$/u.exec(p))) out.goal = m[1]!;
      else out.extra.push(p);
    }
  }
  return out;
}

/** 설정이 하나도 없으면 빈 배열 */
export function formatMeta(m: HeadingMeta): string[] {
  const parts: string[] = [];
  if (m.source) parts.push(`🔗 ${m.source}`);
  if (m.cadence) parts.push(`📥 ${formatCadence(m.cadence)}`);
  if (m.template?.length) parts.push(`🧩 ${m.template.join(', ')}`);
  if (m.goal) parts.push(`🎯 ${m.goal}`);
  parts.push(...m.extra);
  return parts.length ? [`> ${parts.join(' · ')}`] : [];
}

// ── 반복 표기 ──

/** 할 일 내용 끝의 반복 표기 (`3×15`, `15회`, `30분`, `5km`). 화면의 칩용 */
export function splitReps(text: string): { text: string; reps?: string } {
  const m = /\s+(\d+\s*[x×]\s*\d+(?:\s*(?:회|분|초|km|m))?|\d+(?:\.\d+)?\s*(?:회|분|초|시간|km|m|세트))$/iu.exec(stripTags(text));
  if (!m) return { text };
  const reps = m[1]!.replace(/\s*[x×]\s*/i, '×').replace(/\s+/g, '');
  const at = text.lastIndexOf(m[1]!);
  return { text: (text.slice(0, at) + text.slice(at + m[1]!.length)).replace(/\s+/g, ' ').trim(), reps };
}

/** 카테고리로 등록된 #태그만 뺀 글 (색으로 대신 보여 줄 때). 등록 안 된 태그는 그대로 */
export function stripCategoryTags(text: string, cats: readonly Category[]): string {
  if (!cats.length) return text;
  const known = new Set(cats.map((c) => c.tag));
  const t = text.replace(/(^|\s)#([\p{L}\p{N}_-]+)/gu, (m, sp: string, tag: string) => (known.has(tag.toLowerCase()) ? sp : m)).replace(/\s+/g, ' ').trim();
  return t || text;
}

/** 본문에서 `#태그`를 뺀 글 (화면 표시용) */
export function stripTags(text: string): string {
  return text.replace(/(^|\s)#[\p{L}\p{N}_-]+/gu, '$1').replace(/\s+/g, ' ').trim();
}
