import type { Item, ParsedLine } from './model.js';
import { formatLine } from './parse/line.js';
import { TASK_SECTION, type ParsedDocument } from './parse/document.js';

/**
 * Every Day 루틴의 공통 규칙 (docs/vault-format.md "Every Day"). Vault를 쓰지 않는 함수만 둔다 (vault.ts도 쓴다).
 * - 틀: Roadmap/_everyday.md의 최상위 할 일 (🆔 필수)
 * - 그날 항목: Daily의 할 일 중 📌가 루틴 ID인 것. 없으면 조회가 가상 항목을 만든다
 */

export const EVERYDAY_PATH = 'Roadmap/_everyday.md';

const REF_RE = /^routine:([A-Za-z0-9_-]+)@(\d{4}-\d{2}-\d{2})$/;

/** 가상 항목의 ref */
export const routineRef = (id: string, date: string) => `routine:${id}@${date}`;

export function parseRoutineRef(ref: string): { id: string; date: string } | null {
  const m = REF_RE.exec(ref);
  return m ? { id: m[1]!, date: m[2]! } : null;
}

export type RoutineTemplate = Item & { id: string };

export function routineTemplates(doc: ParsedDocument | null): RoutineTemplate[] {
  return (doc?.items ?? []).filter((i): i is RoutineTemplate => i.parentLine === undefined && i.kind === 'task' && !!i.id);
}

/** 그날만 건너뛴 루틴 항목 (`[-]` + 📌). 조회·집계에서 뺀다 */
export function isSkipped(i: Pick<Item, 'kind' | 'status' | 'origin'>): boolean {
  return i.kind === 'task' && i.status === '-' && !!i.origin;
}

/** 그 루틴이 그날 나오는지 (➕ 만든 날부터) */
export const routineOn = (t: RoutineTemplate, date: string) => !t.created || t.created <= date;

/** 틀로 그날 항목 줄 만들기: 내용·시간 + 📌 + 새 🆔 */
export function routineLine(t: RoutineTemplate, id: string, extra: Partial<ParsedLine> = {}): string {
  const p: ParsedLine = { kind: 'task', indent: '', bullet: '-', done: false, text: t.text, tags: [], origin: t.id, id, ...extra };
  if (t.time && !('time' in extra)) p.time = { ...t.time };
  return formatLine(p);
}

/**
 * 그날 Daily에 줄이 없는 루틴의 가상 항목. 파일에는 없고 ref가 `routine:<ID>@<날짜>`.
 * line은 겹치지 않게 음수로 둔다 (목록 그리기용).
 */
export function virtualRoutines(date: string, templates: RoutineTemplate[], dayItems: Item[]): Item[] {
  const have = new Set(dayItems.map((i) => i.origin).filter(Boolean));
  return templates
    .filter((t) => routineOn(t, date) && !have.has(t.id))
    .map((t, n) => {
      const v: Item = {
        kind: 'task',
        indent: '',
        bullet: '-',
        status: ' ',
        done: false,
        text: t.text,
        tags: [...t.tags],
        origin: t.id,
        file: `Daily/${date}.md`,
        line: -1 - n,
        section: TASK_SECTION,
        raw: '',
        ref: routineRef(t.id, date),
        fileDate: date,
      };
      if (t.time) v.time = { ...t.time };
      return v;
    });
}

/** 그날 보여 줄 항목: 건너뛴 루틴 항목은 빼고, 가상 루틴 항목을 더한다 */
export function withRoutines(date: string, items: Item[], templates: RoutineTemplate[]): Item[] {
  return [...items.filter((i) => !isSkipped(i)), ...virtualRoutines(date, templates, items)];
}
