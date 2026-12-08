import { useEffect, useState } from 'react';
import { useStore } from '../store';
import { dayInfo, addDaysStr, fmtLongDate, statusFor, todayStr, useNow, fmtShortDate } from '../lib';
import { PageBody, PageHeader } from '../components/Shell';
import { QuickAdd } from '../components/QuickAdd';
import { ItemTree, justCompleted, useItemText, useLingerRefresh } from '../components/ItemRow';
import { Timeline } from '../components/Timeline';
import { useDrag } from '../drag';
import { Card, Empty, Pager, SectionTitle } from '../components/ui';

export function Day() {
  const { day, dayView, home, go, op, app, hideDone, setHideDone, edit, routines } = useStore();
  useLingerRefresh();
  const itemText = useItemText();
  const now = useNow();
  const today = todayStr();
  const isToday = day === today;
  const [headline, setHeadline] = useState('');
  useEffect(() => setHeadline(dayView?.headline ?? ''), [dayView?.date, dayView?.headline]);

  const items = dayView?.date === day ? dayView.items.filter((i) => i.kind !== 'note') : [];
  // 목록은 할 일만, 파일 순서 그대로: 끌어서 바꾼 순서를 따르고 완료해도 자리를 지킨다 (일정은 타임라인에)
  const allTasks = items.filter((i) => i.kind === 'task').sort((a, b) => a.line - b.line);
  // Every Day 루틴에서 생긴 그날 항목(📌가 루틴)은 따로 묶어 보여 준다. 실제로는 그날의 보통 할 일이다
  const routineIdSet = new Set(routines.map((r) => r.id));
  const isRoutine = (i: (typeof items)[number]) => !!i.origin && routineIdSet.has(i.origin);
  // Every Day 순서(틀 순서)대로
  const routineOrder = new Map(routines.map((r, n) => [r.id, n]));
  const routineTasks = allTasks.filter(isRoutine).sort((a, b) => (routineOrder.get(a.origin!) ?? 0) - (routineOrder.get(b.origin!) ?? 0));
  const tasks = allTasks.filter((i) => !isRoutine(i));
  const alldays = items.filter((i) => i.kind === 'allday');
  const keep = (i: (typeof items)[number]) => !hideDone || !i.done || justCompleted(i.ref);
  const shown = tasks.filter(keep);
  const routineShown = routineTasks.filter(keep);
  const routineDone = routineTasks.filter((i) => i.done).length;
  const statusOf = (i: (typeof items)[number]) => statusFor(i, day, now);
  const doneCount = tasks.filter((i) => i.done).length;
  const taskCount = tasks.length;
  const overdue = isToday ? (home?.today.overdue ?? []) : [];
  // 오늘 볼 때는 다른 날짜에서 오늘 마감/예정인 것도 함께
  const pulledIn = isToday ? (home?.today.items.map((x) => x.item).filter((i) => i.fileDate !== today) ?? []) : [];

  // 다른 날의 항목을 끌어 Tasks 위에 올렸을 때만 강조
  const tasksOver = useDrag((s) => !!s.item && s.item.fileDate !== day && ((s.target?.kind === 'date' && s.target.date === day) || (s.target?.kind === 'reorder' && s.target.date === day)));

  const saveHeadline = () => {
    const v = headline.trim();
    if (v !== (dayView?.headline ?? '')) void op('headline', day, v || null);
  };

  return (
    <>
      <PageHeader
        title={<Pager label={isToday ? 'Today' : fmtShortDate(day)} onPrev={() => go('day', { day: addDaysStr(day, -1) })} onNext={() => go('day', { day: addDaysStr(day, 1) })} onToday={isToday ? undefined : () => go('day', { day: today })} />}
        addDate={day}
      />
      <PageBody>
        <div className="grid gap-5 px-6 py-5 xl:grid-cols-[minmax(0,1fr)_minmax(340px,440px)]">
          <div className="min-w-0 space-y-5">
            <div>
              <div className="mb-1 flex items-center gap-2 text-[12px] text-muted">
                <span className={dayInfo(day).tone}>{fmtLongDate(day)}</span>
                {dayInfo(day).holiday && <span className="rounded bg-sun/15 px-1.5 py-px text-[11px] font-medium text-sun">{dayInfo(day).holiday}</span>}
              </div>
              <input
                value={headline}
                onChange={(e) => setHeadline(e.target.value)}
                onBlur={saveHeadline}
                onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && (e.target as HTMLInputElement).blur()}
                placeholder="이 날의 한 줄 요약 (월 달력에 표시돼요)"
                className="w-full rounded-lg bg-transparent px-1 py-1 text-[20px] font-semibold tracking-tight outline-none placeholder:font-normal placeholder:text-faint hover:bg-surface focus:bg-surface"
              />
            </div>
  
            {overdue.length > 0 && (
              <Card title={<span className="text-warn">Overdue {overdue.length}</span>} right={<span className="text-[11px] text-faint">자동으로 옮기지 않아요 · 끌어서 Tasks나 타임라인에 놓을 수 있어요</span>}>
                <ItemTree items={overdue} rowProps={{ showWhere: true, actions: ['today', 'tomorrow', 'delete'] }} />
              </Card>
            )}
  
            {/* 다른 날의 항목(Overdue 등)을 목록 빈 곳에 놓으면 이날 맨 끝으로 옮긴다. 줄 위에 놓으면 그 자리에 */}
            <div data-drop="date" data-date={day} className={`rounded-xl transition-shadow ${tasksOver ? 'ring-2 ring-accent/60' : ''}`}>
            <Card
              title={`Tasks${taskCount ? ` · ${doneCount}/${taskCount} done` : ''}`}
              right={
                <button type="button" onClick={() => setHideDone(!hideDone)} className="text-[12px] text-muted hover:text-ink">
                  {hideDone ? 'Show done' : 'Hide done'}
                </button>
              }
            >
              {routineTasks.length > 0 && (
                <div className="mb-2 border-b border-line pb-2">
                  <div className="mb-0.5 flex items-center gap-2 px-2 text-[11px] font-medium text-faint">
                    Every Day
                    <span className="tabular font-normal">
                      {routineDone}/{routineTasks.length}
                    </span>
                  </div>
                  {routineShown.length ? (
                    <ItemTree items={routineShown} statusOf={isToday ? statusOf : (i) => statusFor(i, day, now)} rowProps={{ actions: ['delete'], compact: true }} />
                  ) : (
                    <p className="px-2 py-1 text-[12px] text-faint">모두 했어요.</p>
                  )}
                </div>
              )}
              {alldays.length > 0 && (
                <div className="mb-2 flex flex-wrap gap-1.5">
                  {alldays.map((e) => (
                    <button key={e.ref} type="button" onClick={() => edit(e)} className="flex items-center gap-1.5 rounded-md border border-line/70 px-2 py-0.5 text-[12px] text-muted hover:text-ink" title="All-day event">
                      <span className="h-1.5 w-1.5 rounded-full bg-event" />
                      {itemText(e.text)}
                    </button>
                  ))}
                </div>
              )}
              {shown.length ? (
                <ItemTree items={shown} statusOf={isToday ? statusOf : (i) => statusFor(i, day, now)} rowProps={{ reorder: true }} />
              ) : (
                <Empty>{tasks.length ? '모두 완료했어요.' : '아직 할 일이 없어요. 위에서 추가하세요.'}</Empty>
              )}
              {pulledIn.length > 0 && (
                <div className="mt-3 border-t border-line pt-3">
                  <SectionTitle>Due or scheduled today</SectionTitle>
                  <ItemTree items={pulledIn} rowProps={{ showWhere: true, actions: ['today', 'delete'] }} />
                </div>
              )}
              <QuickAdd defaultDate={day} className="mt-3" placeholder="Add to this day — 예: 14시-15시 회의 @ · 보고서 !" />
            </Card>
            </div>
  
            {dayView?.memo && (
              <Card title="Notes">
                <p className="text-[13px] leading-relaxed whitespace-pre-wrap text-muted">{dayView.memo}</p>
              </Card>
            )}
          </div>
  
          <Card title="Timeline" right={<span className="text-[11px] text-faint">끌어서 이동 · 아래 끝 끌어서 길이 조절</span>} className="self-start xl:sticky xl:top-[72px]">
            <Timeline items={items} statusOf={statusOf} now={now} date={day} isToday={isToday} dayStart={app?.dayStart ?? '08:00'} dayEnd={app?.dayEnd ?? '19:00'} maxHeight={680} />
          </Card>
        </div>
      </PageBody>
    </>
  );
}
