import type { Item, ParsedLine, TimeRange } from './model.js';
import { memoLength, memoLines } from './memo.js';
import { isDateString, isMonthString, isYearString } from './dates.js';
import { generateId } from './ids.js';
import { formatLine, isValidTime, normalizeTime } from './parse/line.js';
import { GOAL_SECTION, MEMO_SECTION, TASK_SECTION, itemBlock, parseDocument, type ParsedDocument } from './parse/document.js';
import { appendToSection, joinLines, replaceLines, setFrontmatterField } from './write/edit.js';
import { INBOX_FILE, Vault, VaultError, dailyPath, monthlyPath, yearlyPath } from './vault.js';
import { EVERYDAY_PATH, isSkipped, routineTemplates } from './routines.js';
import { toDateString } from './dates.js';

/** 📌가 루틴(틀)을 가리키는지 */
async function isRoutineOrigin(vault: Vault, origin: string | undefined): Promise<boolean> {
  if (!origin) return false;
  return routineTemplates(await vault.readDoc(EVERYDAY_PATH)).some((t) => t.id === origin);
}

/**
 * 틀을 고친 뒤: 오늘 이후 Daily의 그 루틴 미완료 항목을 틀의 내용·시간으로 다시 맞춘다 (나중 수정이 이긴다).
 * 가상 항목은 조회할 때 틀을 쓰므로 따로 할 일이 없다. 완료·건너뜀·지난 날 항목은 그대로.
 */
export async function propagateRoutine(vault: Vault, id: string, today = toDateString(new Date())): Promise<number> {
  const t = routineTemplates(await vault.readDoc(EVERYDAY_PATH)).find((x) => x.id === id);
  if (!t) return 0;
  let n = 0;
  for (const date of await vault.listDailyDates(today)) {
    const doc = await vault.readDoc(dailyPath(date));
    const hits = (doc?.items ?? []).filter((i) => i.origin === id && i.parentLine === undefined && i.kind === 'task' && !i.done && !isSkipped(i));
    if (!hits.length) continue;
    await vault.modify(dailyPath(date), (d) => {
      let lines = d.lines;
      let changed = false;
      for (const it of d.items) {
        if (it.origin !== id || it.parentLine !== undefined || it.kind !== 'task' || it.done || isSkipped(it)) continue;
        const next: ParsedLine = { ...it, text: t.text, tags: [] };
        if (t.time) next.time = { ...t.time };
        else delete next.time;
        const line = formatLine(next);
        if (line === formatLine(it)) continue;
        lines = replaceLines(lines, it.line, it.line + 1, [line]);
        changed = true;
        n++;
      }
      return changed ? lines : null;
    });
  }
  return n;
}

/** 틀(Every Day 목록)의 줄을 고친 경우 그 루틴 전체에 반영 */
async function afterTemplateEdit(vault: Vault, item: Item): Promise<void> {
  if (item.file === EVERYDAY_PATH && item.id) await propagateRoutine(vault, item.id);
}

/**
 * 볼트를 수정하는 작업들. 앱과 MCP 서버가 공통으로 쓴다.
 * 모든 작업은 Vault.modify를 거쳐서 "수정 직전 다시 읽기 → 바뀐 줄만 교체 → 원자적 쓰기"를 따른다.
 */

export interface AddTaskInput {
  text: string;
  /** 없으면 Inbox */
  date?: string;
  start?: string;
  end?: string;
  due?: string;
  scheduled?: string;
  /** 하위 항목으로 넣을 부모의 ref. 있으면 date는 무시하고 부모 파일에 넣는다 */
  parentRef?: string;
}

export interface AddEventInput {
  date: string;
  title: string;
  /** 없으면 종일 */
  start?: string;
  end?: string;
}

export interface UpdateTaskPatch {
  text?: string;
  due?: string | null;
  scheduled?: string | null;
}

function fail(msg: string): never {
  throw new VaultError(msg);
}

function checkDate(d: string | undefined | null, name: string): void {
  if (d && !isDateString(d)) fail(`${name} 날짜 형식이 잘못됨 (YYYY-MM-DD): ${d}`);
}

function checkTimes(start?: string, end?: string): { start?: string; end?: string } {
  const s = start ? normalizeTime(start) : undefined;
  const e = end ? normalizeTime(end) : undefined;
  if (s && !isValidTime(s)) fail(`시작 시간 형식이 잘못됨 (HH:mm): ${start}`);
  if (e && !isValidTime(e)) fail(`끝 시간 형식이 잘못됨 (HH:mm): ${end}`);
  if (e && !s) fail('끝 시간만 있고 시작 시간이 없음');
  if (s && e && e <= s) fail(`끝 시간이 시작 시간보다 빠름: ${s}-${e}`);
  const out: { start?: string; end?: string } = {};
  if (s) out.start = s;
  if (e) out.end = e;
  return out;
}

function cleanText(text: string): string {
  const t = text.replace(/[\r\n]+/g, ' ').trim();
  if (!t) fail('내용이 비어 있음');
  return t;
}

function findById(doc: ParsedDocument, id: string): Item {
  const item = doc.items.find((i) => i.id === id);
  if (!item) fail(`ID ${id} 항목을 찾지 못함`);
  return item;
}

/** 수정 직전에 다시 읽은 문서에서 같은 항목을 다시 찾는다 */
function relocate(doc: ParsedDocument, original: Item): Item {
  if (original.id) return findById(doc, original.id);
  const item = doc.items.find((i) => i.line === original.line && i.raw === original.raw);
  if (!item) fail('파일이 그 사이 바뀌어서 항목 위치를 확인할 수 없음. 다시 조회한 뒤 시도');
  return item;
}

async function locate(vault: Vault, ref: string): Promise<{ doc: ParsedDocument; item: Item }> {
  const found = await vault.findItem(ref);
  if (!found) fail(`항목을 찾지 못함: ${ref}`);
  return found;
}

/** 한 항목의 줄만 바꾸는 공통 경로. 🆔가 없으면 이때 붙인다 */
export async function mutateItem(vault: Vault, ref: string, fn: (p: ParsedLine) => ParsedLine): Promise<Item> {
  return mutateLine(vault, ref, fn);
}

/** 원본(📌) 항목 줄 고치기. 원본이 지워졌으면 아무것도 안 한다 */
async function touchOrigin(vault: Vault, origin: string, fn: (p: ParsedLine) => ParsedLine | null): Promise<void> {
  const found = await vault.findItem(origin);
  // 루틴 틀(Every Day)은 그날 항목과 따로 논다: 완료·날짜를 옮기지 않는다
  if (!found || found.doc.type !== 'roadmap') return;
  await mutateLine(vault, origin, (p) => fn(p) ?? p);
}

async function mutateLine(vault: Vault, ref: string, fn: (p: ParsedLine) => ParsedLine): Promise<Item> {
  const { item: found } = await locate(vault, ref);
  const ids = found.id ? undefined : await vault.allIds();
  let id = found.id;
  await vault.modify(found.file, (doc) => {
    const item = relocate(doc, found);
    const before = formatLine(item);
    const next = fn({ ...item, tags: [...item.tags] });
    if (!next.id) next.id = id ?? generateId(ids ?? new Set());
    id = next.id;
    const after = formatLine(next);
    // 실제로 바뀐 게 없으면 원래 줄(사용자 기호 순서 등)을 그대로 둔다
    if (after === before) return null;
    return replaceLines(doc.lines, item.line, item.line + 1, [after]);
  });
  const doc = await vault.readDoc(found.file);
  return findById(doc ?? fail('파일이 사라짐'), id ?? fail('ID 없음'));
}

function newTaskLine(input: Omit<AddTaskInput, 'parentRef' | 'date'>, id: string, indent = ''): string {
  const p: ParsedLine = { kind: 'task', indent, bullet: '-', done: false, text: input.text, tags: [], id };
  const t = checkTimes(input.start, input.end);
  if (t.start) p.time = t.end ? { start: t.start, end: t.end } : { start: t.start };
  if (input.due) p.due = input.due;
  if (input.scheduled) p.scheduled = input.scheduled;
  return formatLine(p);
}

export async function addTask(vault: Vault, input: AddTaskInput): Promise<Item> {
  const text = cleanText(input.text);
  checkDate(input.date, 'date');
  checkDate(input.due, 'due');
  checkDate(input.scheduled, 'scheduled');
  const ids = await vault.allIds();
  const id = generateId(ids);

  if (input.parentRef) {
    const { item: parent } = await locate(vault, input.parentRef);
    await vault.modify(parent.file, (doc) => {
      const p = relocate(doc, parent);
      const [, end] = itemBlock(doc, p);
      const line = newTaskLine({ ...input, text }, id, `${p.indent}  `);
      return replaceLines(doc.lines, end, end, [line]);
    });
    const doc = await vault.readDoc(parent.file);
    return findById(doc ?? fail('파일이 사라짐'), id);
  }

  const file = input.date ? dailyPath(input.date) : INBOX_FILE;
  const line = newTaskLine({ ...input, text }, id);
  const doc = await vault.modify(file, (d) => appendToSection(d, TASK_SECTION, [line], { before: MEMO_SECTION }));
  return findById(doc, id);
}

export async function addEvent(vault: Vault, input: AddEventInput): Promise<Item> {
  const title = cleanText(input.title);
  checkDate(input.date, 'date');
  const t = checkTimes(input.start, input.end);
  const id = generateId(await vault.allIds());
  const p: ParsedLine = {
    kind: t.start ? 'event' : 'allday',
    indent: '',
    bullet: '-',
    done: false,
    text: title,
    tags: [],
    id,
  };
  if (t.start) p.time = t.end ? { start: t.start, end: t.end } : { start: t.start };
  const doc = await vault.modify(dailyPath(input.date), (d) =>
    appendToSection(d, TASK_SECTION, [formatLine(p)], { before: MEMO_SECTION }),
  );
  return findById(doc, id);
}

export async function updateTask(vault: Vault, ref: string, patch: UpdateTaskPatch): Promise<Item> {
  checkDate(patch.due, 'due');
  checkDate(patch.scheduled, 'scheduled');
  const text = patch.text !== undefined ? cleanText(patch.text) : undefined;
  const item = await mutateLine(vault, ref, (p) => {
    if (text !== undefined) p.text = text;
    if (patch.due !== undefined) {
      if (patch.due) p.due = patch.due;
      else delete p.due;
    }
    if (patch.scheduled !== undefined) {
      if (patch.scheduled) p.scheduled = patch.scheduled;
      else delete p.scheduled;
    }
    return p;
  });
  await afterTemplateEdit(vault, item);
  return item;
}

/** 시간 할당·변경. start가 없으면 시간을 뺀다 (일정은 종일로 바뀜) */
export async function setTaskTime(vault: Vault, ref: string, start?: string, end?: string): Promise<Item> {
  const t = checkTimes(start, end);
  const item = await mutateLine(vault, ref, (p) => {
    if (p.kind === 'note') fail('체크박스나 시간이 없는 글머리에는 시간을 넣을 수 없음');
    if (t.start) {
      p.time = t.end ? { start: t.start, end: t.end } : { start: t.start };
      if (p.kind === 'allday') p.kind = 'event';
    } else {
      delete p.time;
      if (p.kind === 'event') p.kind = 'allday';
    }
    return p;
  });
  await afterTemplateEdit(vault, item);
  return item;
}

/**
 * 완료/완료 취소. 부모와 하위 할 일은 함께 움직인다:
 * - 아래로: 부모를 완료/완료 취소하면 하위 할 일(손자까지)도 모두 완료/완료 취소
 * - 위로: 하위 할 일이 모두 완료되면 부모도 자동 완료, 하나라도 안 끝났으면 부모도 완료 취소 (조부모까지 차례로)
 * 이미 원하는 상태인 줄은 건드리지 않는다 (완료 날짜 ✅ 보존). 할 일이 아닌 줄(메모·일정)은 세지 않는다.
 */
export async function completeTask(vault: Vault, ref: string, today: string, done = true): Promise<Item> {
  checkDate(today, 'today');
  const item = await completeLine(vault, ref, today, done);
  if (item.id) await cascadeDone(vault, item.file, item.id, today, done);
  if (item.id) await linkDone(vault, item.file, item.id, today);
  return item;
}

/**
 * 꺼낸 할 일 ↔ 원본의 완료 상태 맞추기 (vault-format "꺼내기" 4번).
 * - 꺼낸 쪽: 이번에 바뀐 블록(하위 포함)과 위 부모들 중 📌가 있는 할 일의 원본을 같은 상태로
 * - 원본 쪽(로드맵에서 완료): ⏳ 날짜의 Daily에 있는 꺼낸 할 일을 같은 상태로
 */
async function linkDone(vault: Vault, file: string, id: string, today: string): Promise<void> {
  const doc = await vault.readDoc(file);
  const it = doc?.items.find((i) => i.id === id);
  if (!doc || !it) return;
  const [, end] = itemBlock(doc, it);
  const affected = doc.items.filter((x) => x.line >= it.line && x.line < end);
  for (let pl = it.parentLine; pl !== undefined; ) {
    const parent = doc.items.find((x) => x.line === pl);
    if (!parent) break;
    affected.push(parent);
    pl = parent.parentLine;
  }
  for (const x of affected) {
    if (x.kind !== 'task' || !x.origin) continue;
    const want = x.done;
    await touchOrigin(vault, x.origin, (p) => (p.kind === 'task' && p.done !== want ? setDone(p, today, want) : null));
  }
  if (doc.type === 'roadmap' && it.scheduled && it.kind === 'task') {
    const daily = await vault.readDoc(dailyPath(it.scheduled));
    const copy = daily?.items.find((x) => x.origin === id && x.kind === 'task');
    if (copy?.id && copy.done !== it.done) {
      await completeLine(vault, copy.id, today, it.done);
      await cascadeDone(vault, copy.file, copy.id, today, it.done);
    }
  }
}

function setDone(p: ParsedLine, today: string, done: boolean): ParsedLine {
  p.done = done;
  if (done) {
    p.status = 'x';
    p.doneDate = today;
  } else {
    p.status = ' ';
    delete p.doneDate;
  }
  return p;
}

async function cascadeDone(vault: Vault, file: string, id: string, today: string, done: boolean): Promise<void> {
  await vault.modify(file, (doc) => {
    const it = findById(doc, id);
    // 줄 번호 → 바뀐 뒤의 완료 상태
    const state = new Map<number, boolean>();
    for (const x of doc.items) if (x.kind === 'task') state.set(x.line, !!x.done);
    state.set(it.line, done);
    // 아래로: 블록 안 하위 할 일 모두 같은 상태로
    const [, end] = itemBlock(doc, it);
    for (const c of doc.items) if (c.line > it.line && c.line < end && c.kind === 'task') state.set(c.line, done);
    // 위로: 부모마다 바로 아래 하위 할 일이 모두 끝났는지로 다시 정한다
    for (let pl = it.parentLine; pl !== undefined; ) {
      const parent = doc.items.find((x) => x.line === pl);
      if (!parent) break;
      if (parent.kind === 'task') {
        const kids = doc.items.filter((x) => x.parentLine === parent.line && x.kind === 'task');
        if (kids.length) state.set(parent.line, kids.every((k) => state.get(k.line)));
      }
      pl = parent.parentLine;
    }
    const targets = doc.items.filter((x) => x.kind === 'task' && x.line !== it.line && state.get(x.line) !== !!x.done);
    if (!targets.length) return null;
    let lines = doc.lines;
    for (const t of targets) lines = replaceLines(lines, t.line, t.line + 1, [formatLine(setDone({ ...t, tags: [...t.tags] }, today, !!state.get(t.line)))]);
    return lines;
  });
}

async function completeLine(vault: Vault, ref: string, today: string, done: boolean): Promise<Item> {
  return mutateLine(vault, ref, (p) => {
    if (p.kind !== 'task') fail('체크박스가 있는 할 일만 완료 처리할 수 있음');
    return setDone(p, today, done);
  });
}

/**
 * 같은 파일 안에서 순서 바꾸기: ref 항목을 하위 항목까지 블록째 target 바로 앞(before) 또는 뒤(after)로 옮긴다.
 * 둘은 같은 부모 아래 형제여야 한다 (들여쓰기가 같아서 줄만 옮기면 된다). 완료 여부·내용은 그대로.
 */
export async function reorderTask(vault: Vault, ref: string, targetRef: string, position: 'before' | 'after'): Promise<Item> {
  // 줄 번호 ref는 옮기면 바뀌므로 먼저 ID를 확정한다
  const a = await mutateLine(vault, ref, (p) => p);
  const b = await mutateLine(vault, targetRef, (p) => p);
  const id = a.id ?? fail('ID 없음');
  const tid = b.id ?? fail('ID 없음');
  if (id === tid) return a;
  if (a.file !== b.file) fail('같은 파일 안에서만 순서를 바꿀 수 있음');
  await vault.modify(a.file, (doc) => {
    const it = findById(doc, id);
    const tg = findById(doc, tid);
    if (it.parentLine !== tg.parentLine || it.section !== tg.section) fail('같은 부모 아래 항목끼리만 순서를 바꿀 수 있음');
    const [s, e] = itemBlock(doc, it);
    const [ts, te] = itemBlock(doc, tg);
    const block = doc.lines.slice(s, e);
    const rest = [...doc.lines.slice(0, s), ...doc.lines.slice(e)];
    const shift = (n: number) => (n > s ? n - (e - s) : n);
    const at = shift(position === 'before' ? ts : te);
    const next = [...rest.slice(0, at), ...block, ...rest.slice(at)];
    return next.every((l, i) => l === doc.lines[i]) ? null : next;
  });
  const doc = (await vault.readDoc(a.file)) ?? fail('파일이 사라짐');
  return findById(doc, id);
}

/** 하위 항목까지 블록째 다른 날짜(또는 Inbox)로 옮긴다 */
export async function moveTask(vault: Vault, ref: string, toDate?: string): Promise<Item> {
  checkDate(toDate, 'toDate');
  // 루틴 항목은 그날에 붙어 있다 (옮기면 원래 날에 가상 항목이 다시 생긴다)
  const pre = await vault.findItem(ref);
  if (pre?.item.fileDate && (await isRoutineOrigin(vault, pre.item.origin))) fail('루틴 항목은 다른 날로 옮길 수 없음');
  // 먼저 ID를 확정해서 옮긴 뒤에도 찾을 수 있게 한다
  const withId = await mutateLine(vault, pre?.item.ref ?? ref, (p) => p);
  const id = withId.id ?? fail('ID 없음');
  const target = toDate ? dailyPath(toDate) : INBOX_FILE;
  if (target === withId.file && !withId.parentLine) return withId;

  const srcDoc = (await vault.readDoc(withId.file)) ?? fail('파일이 사라짐');
  const src = findById(srcDoc, id);
  const [s, e] = itemBlock(srcDoc, src);
  const baseIndent = src.indent;
  const block = srcDoc.lines.slice(s, e).map((l) => (l.startsWith(baseIndent) ? l.slice(baseIndent.length) : l.trimStart()));

  if (target === withId.file) {
    // 같은 파일 안에서 하위 항목을 최상위로 올리는 경우
    await vault.modify(target, (doc) => {
      const it = findById(doc, id);
      const [bs, be] = itemBlock(doc, it);
      const removed = parseDocument(joinLines(replaceLines(doc.lines, bs, be, []), doc.eol), doc.file);
      return appendToSection(removed, TASK_SECTION, block, { before: MEMO_SECTION });
    });
  } else {
    // 대상에 먼저 쓰고 원본에서 지운다 (중간에 실패하면 사라지는 대신 중복이 남는다)
    await vault.modify(target, (doc) => appendToSection(doc, TASK_SECTION, block, { before: MEMO_SECTION }));
    await vault.modify(withId.file, (doc) => {
      const it = findById(doc, id);
      const [bs, be] = itemBlock(doc, it);
      return replaceLines(doc.lines, bs, be, []);
    });
  }
  if (withId.origin) {
    await touchOrigin(vault, withId.origin, (p) => {
      if (toDate) p.scheduled = toDate;
      else delete p.scheduled;
      return p;
    });
  }
  const doc = (await vault.readDoc(target)) ?? fail('파일이 사라짐');
  return findById(doc, id);
}

export async function deleteTask(vault: Vault, ref: string): Promise<void> {
  const { item: found } = await locate(vault, ref);
  // 그날 루틴 항목을 지우면 그날만 건너뜀([-])으로 남긴다 (지우면 가상 항목이 다시 생긴다)
  if (found.fileDate && (await isRoutineOrigin(vault, found.origin))) {
    await mutateLine(vault, found.ref, (p) => {
      p.status = '-';
      p.done = true;
      delete p.doneDate;
      return p;
    });
    return;
  }
  await vault.modify(found.file, (doc) => {
    const item = relocate(doc, found);
    const [s, e] = itemBlock(doc, item);
    return replaceLines(doc.lines, s, e, []);
  });
  // 꺼낸 할 일을 지우면 원본의 ⏳를 뗀다 (다른 날로 다시 꺼낸 경우는 그대로)
  if (found.origin && found.fileDate) {
    const day = found.fileDate;
    await touchOrigin(vault, found.origin, (p) => {
      if (p.scheduled !== day) return null;
      delete p.scheduled;
      return p;
    });
  }
}

/**
 * 종류 바꾸기: 할 일(체크박스) ↔ 일정(체크박스 없음, 시간 필요) ↔ 종일 일정.
 * 일정으로 바꾸는데 시간이 없으면 종일 일정이 된다.
 */
/**
 * 종류 바꾸기. 일정(event)은 시간이 있어야 하므로, 시간이 없는 항목은 at을 시간으로 넣는다.
 * at도 없으면 종일 일정이 된다.
 */
export async function setKind(vault: Vault, ref: string, kind: 'task' | 'event' | 'allday', at?: TimeRange): Promise<Item> {
  const t = at ? checkTimes(at.start, at.end) : undefined;
  return mutateLine(vault, ref, (p) => {
    if (kind === 'event' && !p.time && t?.start) p.time = t.end ? { start: t.start, end: t.end } : { start: t.start };
    if (kind === 'task') {
      p.kind = 'task';
      p.status ??= ' ';
      p.done = p.status !== ' ';
    } else {
      p.kind = kind === 'event' && p.time ? 'event' : 'allday';
      if (p.kind === 'allday') delete p.time;
      delete p.status;
      delete p.doneDate;
      p.done = false;
    }
    return p;
  });
}

/** 항목 메모 정하기. 빈 글이면 메모를 지운다 (memo.ts) */
export async function setMemo(vault: Vault, ref: string, memo: string | null): Promise<Item> {
  const found = (await vault.findItem(ref)) ?? fail(`항목을 찾지 못함: ${ref}`);
  const { item } = found;
  const doc = await vault.modify(item.file, (d) => {
    const it = d.items.find((i) => i.line === item.line && i.raw === item.raw) ?? fail('항목이 그 사이 바뀜. 다시 시도');
    const n = memoLength(d.lines, it.line + 1, it.indent);
    return replaceLines(d.lines, it.line + 1, it.line + 1 + n, memoLines(memo, it.indent));
  });
  return doc.items.find((i) => i.line === item.line) ?? fail('항목이 사라짐');
}

/** 연(YYYY) 또는 월(YYYY-MM) 목표 하나 추가 */
export async function addGoal(vault: Vault, period: string, text: string): Promise<Item> {
  const file = isMonthString(period) ? monthlyPath(period) : isYearString(period) ? yearlyPath(period) : fail(`기간 형식이 잘못됨 (YYYY 또는 YYYY-MM): ${period}`);
  const id = generateId(await vault.allIds());
  const line = formatLine({ kind: 'task', indent: '', bullet: '-', done: false, text: cleanText(text), tags: [], id });
  const doc = await vault.modify(file, (d) => appendToSection(d, GOAL_SECTION, [line], { before: MEMO_SECTION }));
  return findById(doc, id);
}

export async function setHeadline(vault: Vault, date: string, text: string | null): Promise<void> {
  checkDate(date, 'date');
  const value = text?.replace(/[\r\n]+/g, ' ').trim() || undefined;
  await vault.modify(dailyPath(date), (doc) => setFrontmatterField(doc, 'headline', value));
}

/**
 * 연(YYYY) 또는 월(YYYY-MM) 목표 목록을 통째로 정한다.
 * 같은 내용의 기존 목표는 줄(완료 상태, ID 포함)을 그대로 유지한다.
 */
export async function setGoals(vault: Vault, period: string, goals: string[]): Promise<Item[]> {
  const file = isMonthString(period) ? monthlyPath(period) : isYearString(period) ? yearlyPath(period) : fail(`기간 형식이 잘못됨 (YYYY 또는 YYYY-MM): ${period}`);
  const texts = goals.map(cleanText);
  const ids = await vault.allIds();
  const doc = await vault.modify(file, (d) => {
    const existing = d.items.filter((i) => i.section === GOAL_SECTION && i.parentLine === undefined);
    const lines = texts.map((t) => {
      const keep = existing.find((i) => i.text === t);
      if (keep) return d.lines.slice(...itemBlock(d, keep)).join('\n');
      return formatLine({ kind: 'task', indent: '', bullet: '-', done: false, text: t, tags: [], id: generateId(ids) });
    }).flatMap((l) => l.split('\n'));

    const sec = d.sections.find((s) => s.title === GOAL_SECTION);
    if (!sec) return appendToSection(d, GOAL_SECTION, lines, { before: MEMO_SECTION });
    // 섹션 본문 중 목록 부분만 교체하고, 앞뒤 일반 문장은 남긴다
    const listLines = new Set<number>();
    for (const it of existing) {
      const [s, e] = itemBlock(d, it);
      for (let i = s; i < e; i++) listLines.add(i);
    }
    const body: string[] = [];
    let inserted = false;
    for (let i = sec.start; i < sec.end; i++) {
      if (listLines.has(i)) {
        if (!inserted) {
          body.push(...lines);
          inserted = true;
        }
        continue;
      }
      body.push(d.lines[i] ?? '');
    }
    if (!inserted) {
      let at = body.length;
      while (at > 0 && (body[at - 1] ?? '').trim() === '') at--;
      body.splice(at, 0, ...lines);
    }
    return replaceLines(d.lines, sec.start, sec.end, body);
  });
  return doc.items.filter((i) => i.section === GOAL_SECTION && i.parentLine === undefined);
}
