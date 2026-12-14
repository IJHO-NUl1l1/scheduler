import type { ItemKind, Priority } from '../model.js';

/** 서버 표의 열과 같은 이름을 쓴다 (supabase/migrations). 병합 규칙은 DB 함수 merge_change와 같아야 한다 */

export type Scope = 'day' | 'month' | 'year' | 'inbox';

/** items 행의 내용. 할 일·일정·목표 줄 하나 */
export interface ItemData {
  id: string;
  text: string;
  priority: Priority | null;
  recurrence: string | null;
  /** 체크박스 안 문자. 할 일이 아니면 null */
  status: string | null;
  done_on: string | null;
  due: string | null;
  scheduled: string | null;
  start_date: string | null;
  created_on: string | null;
  kind: ItemKind;
  time_start: string | null;
  time_end: string | null;
  scope: Scope;
  scope_key: string;
  section: string;
  parent_id: string | null;
  sort_key: string;
  /** 항목 아래 들여쓴 메모 (memo.ts). 예전 앱은 이 열을 모른다 */
  memo?: string | null;
}

/** day_notes 행의 내용. 파일에서 항목이 아닌 부분 */
export interface NoteData {
  scope: Scope;
  scope_key: string;
  headline: string | null;
  memo: string | null;
  extra_sections: string | null;
  frontmatter_extra: Record<string, unknown> | null;
}

/** files 행. 파일 하나를 통째로 (로드맵처럼 줄 단위로 나누지 않는 파일) */
export interface FileData {
  /** 볼트 안 경로 (Roadmap/….md) */
  path: string;
  content: string;
}

/** 통째로 동기화하는 파일인지. 서버 표의 check와 같은 규칙 */
export const isWholeFile = (path: string): boolean => /^Roadmap\/[^/\\.][^/\\]{0,199}\.md$/.test(path);

/** 묶음 이름 → 마지막으로 고친 시각(HLC) */
export type Clocks = Record<string, string>;
export type Synced<T> = T & { clocks: Clocks; deleted: boolean };
/** 바뀐 묶음의 시각과 그 묶음의 열 */
export type Change<T> = Partial<T> & { clocks: Clocks; deleted?: boolean };
export type Groups = Readonly<Record<string, readonly string[]>>;

/** 함께 바뀌어야 맞는 열끼리 묶는다. 병합은 묶음 단위로 한다 */
export const ITEM_GROUPS = {
  content: ['text', 'priority', 'recurrence'],
  status: ['status', 'done_on'],
  dates: ['due', 'scheduled', 'start_date', 'created_on'],
  time: ['kind', 'time_start', 'time_end'],
  place: ['scope', 'scope_key', 'section', 'parent_id', 'sort_key'],
  memo: ['memo'],
  deleted: ['deleted'],
} as const satisfies Groups;

/** 파일 전체가 한 묶음: 나중에 고친 쪽이 파일 전체를 가진다 */
export const FILE_GROUPS = {
  content: ['content'],
  deleted: ['deleted'],
} as const satisfies Groups;

export const NOTE_GROUPS = {
  headline: ['headline'],
  memo: ['memo'],
  extra_sections: ['extra_sections'],
  frontmatter_extra: ['frontmatter_extra'],
  deleted: ['deleted'],
} as const satisfies Groups;

/**
 * 다음 HLC. last는 지금까지 만들거나 받은 것 중 가장 큰 값.
 * 이 기기의 시계가 느려도 이미 본 변경보다 항상 뒤가 된다.
 */
export function nextHlc(last: string | null, device: string, now = Date.now()): string {
  let ms = now;
  let count = 0;
  if (last && Number(last.slice(0, 13)) >= now) {
    ms = Number(last.slice(0, 13));
    count = Number(last.slice(14, 18)) + 1;
    if (count > 9999) {
      ms++;
      count = 0;
    }
  }
  return `${String(ms).padStart(13, '0')}-${String(count).padStart(4, '0')}-${device}`;
}

/** cur에 change를 합친다. 묶음마다 나중 시각이 이기고, 삭제보다 나중에 고쳤으면 되살아난다 */
export function mergeRow<T extends object>(cur: Synced<T>, change: Change<T>, groups: Groups): Synced<T> {
  const out: Record<string, unknown> = { ...cur };
  const clocks: Clocks = { ...cur.clocks };
  for (const [group, cols] of Object.entries(groups)) {
    const hlc = change.clocks[group];
    if (!hlc || hlc <= (clocks[group] ?? '')) continue;
    for (const col of cols) out[col] = (change as Record<string, unknown>)[col] ?? null;
    clocks[group] = hlc;
  }
  const deletedAt = clocks['deleted'];
  if (out['deleted'] && deletedAt && Object.values(clocks).some((c) => c > deletedAt)) out['deleted'] = false;
  return { ...out, clocks } as Synced<T>;
}

/** base에서 cur로 바뀐 묶음만 담은 변경. 바뀐 게 없으면 null. cur에 없는(undefined) 열은 비교하지 않는다 */
export function diffRow<T extends object>(base: Partial<T> | null, cur: Partial<T>, groups: Groups, hlc: string): Change<T> | null {
  const out: Record<string, unknown> = {};
  const clocks: Clocks = {};
  const a = (base ?? {}) as Record<string, unknown>;
  const b = cur as Record<string, unknown>;
  for (const [group, cols] of Object.entries(groups)) {
    const known = cols.filter((c) => b[c] !== undefined);
    if (!known.length || (base && known.every((c) => sameValue(a[c], b[c])))) continue;
    for (const c of known) out[c] = b[c];
    clocks[group] = hlc;
  }
  return Object.keys(clocks).length ? ({ ...out, clocks } as Change<T>) : null;
}

/** 값 비교. jsonb는 키 순서를 바꿔서 돌려주므로 순서는 보지 않는다 */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b || (a ?? null) === (b ?? null)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b || Array.isArray(a) !== Array.isArray(b)) return false;
  const x = a as Record<string, unknown>;
  const y = b as Record<string, unknown>;
  const keys = Object.keys(x);
  return keys.length === Object.keys(y).length && keys.every((k) => k in y && sameValue(x[k], y[k]));
}
