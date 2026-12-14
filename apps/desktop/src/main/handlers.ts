import {
  addDays,
  addEvent,
  addGoal,
  addTask,
  completeTask,
  deleteTask,
  getDay,
  getHome,
  getInbox,
  getMonthSummary,
  getRange,
  getYear,
  moveTask,
  reorderTask,
  parseDate,
  parseQuickAdd,
  setHeadline,
  setKind,
  setMemo,
  setTaskTime,
  toDateString,
  updateTask,
  VaultError,
  getRoadmap,
  getRoutines,
  readCategories,
  addRoadmapItems,
  addSection,
  updateSection,
  renameSection,
  deleteSection,
  addHeading,
  updateHeading,
  upsertCategory,
  removeCategory,
  addEveryday,
  setRoutineDone,
  removeRoutine,
  routineIds,
  pullFromRoadmap,
  sectionName,
  CATEGORIES_FILE,
  type Item,
  type Vault,
} from '@scheduler/core';
import type { OpResult, Ops, Queries } from '../shared/api';
import type { PlannerService } from './planner';

const WEEK = ['일', '월', '화', '수', '목', '금', '토'];

/** "11/27(금)" / "오늘" / "내일" / "인박스" */
function dayLabel(date: string | null | undefined): string {
  if (date === null || date === undefined) return '인박스';
  const today = toDateString(new Date());
  if (date === today) return '오늘';
  if (date === addDays(today, 1)) return '내일';
  const d = parseDate(date);
  return `${d.getMonth() + 1}/${d.getDate()}(${WEEK[d.getDay()]})`;
}

function whereLabel(i: Item): string {
  if (i.fileDate) return dayLabel(i.fileDate);
  if (i.file === 'Inbox.md') return '인박스';
  if (i.file === 'Roadmap/_everyday.md') return 'Every Day';
  if (i.file.startsWith('Roadmap/')) return `로드맵 ${sectionName(i.file)}`;
  const m = /^Monthly\/(\d{4})-(\d{2})/.exec(i.file);
  if (m) return `${Number(m[2])}월 목표`;
  const y = /^Yearly\/(\d{4})/.exec(i.file);
  if (y) return `${y[1]}년 목표`;
  return i.file;
}

function label(i: Item): string {
  const time = i.kind === 'allday' ? '종일 ' : i.time ? `${i.time.start}${i.time.end ? `-${i.time.end}` : ''} ` : '';
  return `${time}${i.text}`;
}

const today = () => toDateString(new Date());

export function makeQueries(getVault: () => Vault | null) {
  const v = () => getVault() ?? (() => {
    throw new VaultError('볼트가 열려 있지 않음');
  })();
  const q: { [K in keyof Queries]: (...args: Queries[K][0]) => Promise<Queries[K][1]> } = {
    home: async () => {
      const vault = v();
      const now = new Date();
      const t = toDateString(now);
      const [home, range] = await Promise.all([getHome(vault, now), getRange(vault, t, addDays(t, 6))]);
      const byDate = new Map(range.map((d) => [d.date, d]));
      const week = Array.from({ length: 7 }, (_, i) => {
        const date = addDays(t, i);
        return byDate.get(date) ?? { date, items: [], memo: '' };
      });
      return { ...home, week };
    },
    day: (date) => getDay(v(), date),
    range: (from, to) => getRange(v(), from, to),
    month: (month) => getMonthSummary(v(), month),
    year: (year) => getYear(v(), year),
    inbox: () => getInbox(v()),
    roadmap: () => getRoadmap(v()),
    categories: async () => readCategories(await v().readDoc(CATEGORIES_FILE)),
    routines: (date) => getRoutines(v(), date),
  };
  return q;
}

export function makeOps(planner: PlannerService) {
  const ops: { [K in keyof Ops]: (...args: Ops[K]) => Promise<OpResult> } = {
    quickAdd: async (text, defaultDate) => {
      const r = await planner.run(async (vault) => {
        const q = parseQuickAdd(text, today(), defaultDate);
        if (!q.text) throw new VaultError('내용이 비어 있음');
        if (q.kind === 'event' && q.date) {
          const ev: Parameters<typeof addEvent>[1] = { date: q.date, title: q.text };
          if (q.start) ev.start = q.start;
          if (q.end) ev.end = q.end;
          return addEvent(vault, ev);
        }
        const input: Parameters<typeof addTask>[1] = { text: q.text };
        if (q.date) input.date = q.date;
        if (q.start) input.start = q.start;
        if (q.end) input.end = q.end;
        if (q.due) input.due = q.due;
        return addTask(vault, input);
      });
      return { message: `추가함 · ${whereLabel(r.value)} · ${label(r.value)}`, item: r.value, ...(r.undoId ? { undoId: r.undoId } : {}) };
    },
    addTask: async (input) => {
      const r = await planner.run((vault) => addTask(vault, input));
      return { message: `추가함 · ${whereLabel(r.value)} · ${label(r.value)}`, item: r.value, ...(r.undoId ? { undoId: r.undoId } : {}) };
    },
    addEvent: async (input) => {
      const r = await planner.run((vault) => addEvent(vault, input));
      return { message: `일정 추가 · ${whereLabel(r.value)} · ${label(r.value)}`, item: r.value, ...(r.undoId ? { undoId: r.undoId } : {}) };
    },
    addGoal: async (period, text) => {
      const r = await planner.run((vault) => addGoal(vault, period, text));
      return { message: `목표 추가 · ${text}`, item: r.value, ...(r.undoId ? { undoId: r.undoId } : {}) };
    },
    update: async (ref, patch) => {
      const r = await planner.run((vault) => updateTask(vault, ref, patch));
      return { message: `수정함 · ${label(r.value)}`, item: r.value, ...(r.undoId ? { undoId: r.undoId } : {}) };
    },
    setTime: async (ref, start, end) => {
      const r = await planner.run((vault) => setTaskTime(vault, ref, start, end));
      const msg = start ? `시간 변경 · ${label(r.value)}` : `시간 뺌 · ${r.value.text}`;
      return { message: msg, item: r.value, ...(r.undoId ? { undoId: r.undoId } : {}) };
    },
    setKind: async (ref, kind, at) => {
      const r = await planner.run((vault) => setKind(vault, ref, kind, at));
      const name = { task: '할 일', event: '일정', allday: '종일 일정' }[r.value.kind as 'task'] ?? '';
      return { message: `${name}(으)로 바꿈 · ${r.value.text}`, item: r.value, ...(r.undoId ? { undoId: r.undoId } : {}) };
    },
    setMemo: async (ref, memo) => {
      const r = await planner.run((vault) => setMemo(vault, ref, memo));
      return { message: `메모 ${r.value.memo ? '저장' : '지움'} · ${label(r.value)}`, item: r.value, ...(r.undoId ? { undoId: r.undoId } : {}) };
    },
    complete: async (ref, done) => {
      const r = await planner.run(async (vault) => {
        // 루틴 목록 줄은 체크하지 않고 그날 기록(Daily ## 루틴)으로 남긴다
        const found = await vault.findItem(ref);
        if (found?.doc.type === 'everyday' && found.item.id) {
          await setRoutineDone(vault, found.item.id, today(), done);
          return found.item;
        }
        return completeTask(vault, ref, today(), done);
      });
      return { message: `${done ? '완료' : '완료 취소'} · ${r.value.text}`, item: r.value, ...(r.undoId ? { undoId: r.undoId } : {}) };
    },
    move: async (ref, toDate) => {
      // 로드맵 항목은 옮기지 않고 그날 할 일로 꺼낸다 (원본은 로드맵에 남고 ⏳ 날짜가 붙는다)
      const r = await planner.run(async (vault) => {
        const found = await vault.findItem(ref);
        if (found?.doc.type === 'roadmap') {
          if (!toDate) throw new VaultError('로드맵 항목은 이미 날짜가 없음');
          return { item: await pullFromRoadmap(vault, ref, toDate), pulled: true };
        }
        if (found?.doc.type === 'everyday') throw new VaultError('루틴은 매일 나타나서 날짜로 옮길 수 없음');
        return { item: await moveTask(vault, ref, toDate ?? undefined), pulled: false };
      });
      const verb = r.value.pulled ? '꺼냄' : '옮김';
      return { message: `${dayLabel(toDate)}(으)로 ${verb} · ${r.value.item.text}`, item: r.value.item, ...(r.undoId ? { undoId: r.undoId } : {}) };
    },
    reorder: async (ref, targetRef, position) => {
      const r = await planner.run((vault) => reorderTask(vault, ref, targetRef, position));
      return { message: `순서 바꿈 · ${r.value.text}`, item: r.value, ...(r.undoId ? { undoId: r.undoId } : {}) };
    },
    remove: async (ref) => {
      const r = await planner.run(async (vault) => {
        const found = await vault.findItem(ref);
        if (!found) throw new VaultError('항목을 찾지 못함');
        // 루틴(틀)을 지우면 오늘 이후의 미완료 루틴 항목도 함께. 그날 루틴 항목을 지우면 그날만 건너뜀
        if (found.doc.type === 'everyday' && found.item.id) {
          await removeRoutine(vault, found.item.id, today());
          return { item: found.item, kind: 'routine' as const };
        }
        const skip = !!found.item.fileDate && !!found.item.origin && (await routineIds(vault)).has(found.item.origin);
        await deleteTask(vault, found.item.ref);
        return { item: found.item, kind: skip ? ('skip' as const) : ('item' as const) };
      });
      const { item, kind } = r.value;
      const msg = kind === 'skip' ? `${dayLabel(item.fileDate)}만 뺌 · ${item.text}` : kind === 'routine' ? `루틴 삭제 · ${item.text}` : `삭제함 · ${item.text}`;
      return { message: msg, ...(r.undoId ? { undoId: r.undoId } : {}) };
    },
    headline: async (date, text) => {
      const r = await planner.run((vault) => setHeadline(vault, date, text));
      return { message: text ? `${dayLabel(date)} 헤드라인 · ${text}` : `${dayLabel(date)} 헤드라인 지움`, ...(r.undoId ? { undoId: r.undoId } : {}) };
    },
    addRoadmapItem: async (section, heading, subheading, text) => {
      const r = await planner.run((vault) => {
        const input: Parameters<typeof addRoadmapItems>[1] = { section, items: [text] };
        if (heading) input.heading = heading;
        if (heading && subheading) input.subheading = subheading;
        return addRoadmapItems(vault, input);
      });
      return { message: `로드맵에 추가 · ${text}`, ...(r.value[0] ? { item: r.value[0] } : {}), ...(r.undoId ? { undoId: r.undoId } : {}) };
    },
    addSection: async (input) => {
      const r = await planner.run((vault) => addSection(vault, input));
      return { message: `섹션 추가 · ${r.value.name}`, ...(r.undoId ? { undoId: r.undoId } : {}) };
    },
    updateSection: async (name, patch) => {
      const r = await planner.run((vault) => updateSection(vault, name, patch));
      return { message: `섹션 수정 · ${r.value.name}`, ...(r.undoId ? { undoId: r.undoId } : {}) };
    },
    renameSection: async (name, to) => {
      const r = await planner.run((vault) => renameSection(vault, name, to));
      return { message: `섹션 이름 바꿈 · ${r.value.name}`, ...(r.undoId ? { undoId: r.undoId } : {}) };
    },
    deleteSection: async (name) => {
      const r = await planner.run((vault) => deleteSection(vault, name));
      return { message: `섹션 삭제 · ${name}`, ...(r.undoId ? { undoId: r.undoId } : {}) };
    },
    addHeading: async (section, name, parent) => {
      const r = await planner.run((vault) => addHeading(vault, { section, name, ...(parent ? { parent } : {}) }));
      return { message: `제목 추가 · ${name}`, ...(r.undoId ? { undoId: r.undoId } : {}) };
    },
    updateHeading: async (section, heading, subheading, patch) => {
      const r = await planner.run((vault) => updateHeading(vault, section, heading, subheading ?? undefined, patch));
      return { message: `제목 수정 · ${patch.name ?? subheading ?? heading}`, ...(r.undoId ? { undoId: r.undoId } : {}) };
    },
    upsertCategory: async (input) => {
      const r = await planner.run((vault) => upsertCategory(vault, input));
      return { message: `카테고리 저장 · #${input.renameTo ?? input.tag}`, ...(r.undoId ? { undoId: r.undoId } : {}) };
    },
    removeCategory: async (tag) => {
      const r = await planner.run((vault) => removeCategory(vault, tag));
      return { message: `카테고리 삭제 · #${tag}`, ...(r.undoId ? { undoId: r.undoId } : {}) };
    },
    addEveryday: async (ref, text) => {
      const r = await planner.run((vault) => addEveryday(vault, ref ? { fromRef: ref } : { text: text ?? '' }));
      return { message: `Every Day에 추가 · ${r.value.text}`, item: r.value, ...(r.undoId ? { undoId: r.undoId } : {}) };
    },
    routineDone: async (id, date, done) => {
      const r = await planner.run((vault) => setRoutineDone(vault, id, date, done));
      return { message: done ? '루틴 완료' : '루틴 완료 취소', ...(r.undoId ? { undoId: r.undoId } : {}) };
    },
  };
  return ops;
}
