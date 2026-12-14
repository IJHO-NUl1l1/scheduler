import { useState } from 'react';
import type { GoalProgress } from '@scheduler/core';
import { useStore } from '../store';
import { MONTH, MONTH_LONG, addMonths, fmtMonth, todayStr } from '../lib';
import { PageBody, PageHeader } from '../components/Shell';
import { ItemTree } from '../components/ItemRow';
import { GoalGauge } from '../components/GoalGauge';
import { RollNumber, useTween } from '../components/Motion';
import { Icon, Pager } from '../components/ui';
import { useTheme } from '../themes';

/**
 * 목표: 이번 달 · 올해 카드 두 개 + 아래에 12개월 달력 게이지.
 * 카드 = 제목 + n/m + 가로 게이지 + 목록 + 추가 칸. 다른 달은 머리줄 ◀ ▶ 또는 아래 게이지를 눌러서.
 * 테마: 카드 장식(CardDecor)·테두리 빛(widget-frame), 게이지 모양(styles.css "목표 게이지").
 */
export function Goals() {
  const { goalsMonth, go, goalsMonthSummary, yearView } = useStore();
  const today = todayStr();
  const toMonth = (m: string) => go('goals', { goalsMonth: m, year: m.slice(0, 4) });
  const year = goalsMonth.slice(0, 4);
  const m = Number(goalsMonth.slice(5));
  const yv = yearView && yearView.year === year ? yearView : null;
  return (
    <>
      <PageHeader title={<Pager label={fmtMonth(goalsMonth)} onPrev={() => toMonth(addMonths(goalsMonth, -1))} onNext={() => toMonth(addMonths(goalsMonth, 1))} onToday={() => toMonth(today.slice(0, 7))} todayLabel="This month" />} />
      <PageBody>
        <div className="mx-auto max-w-[1100px] space-y-5 px-6 py-6">
          <div className="grid items-start gap-5 md:grid-cols-2">
            <GoalCard title={MONTH_LONG[m - 1]!} kicker={`${year} · Month`} period={goalsMonth} goals={goalsMonthSummary?.goals ?? null} placeholder="Add a monthly goal" />
            <GoalCard title={year} kicker="Year" period={year} goals={yv?.goals ?? null} placeholder="Add a yearly goal" />
          </div>
          {yv && (
            <section className="widget-frame rounded-2xl border border-line/60 bg-surface px-5 pt-4 pb-5">
              <div className="mb-3 flex items-baseline gap-3">
                <span className="text-[11px] tracking-[0.12em] text-faint uppercase">{year} at a glance</span>
                <span className="ml-auto text-[11px] text-faint">Days fill as goals get done</span>
              </div>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6">
                {yv.months.map((mo) => (
                  <MonthGauge key={mo.month} month={mo.month} done={mo.goals.done} total={mo.goals.total} selected={mo.month === goalsMonth} today={today} onPick={() => toMonth(mo.month)} />
                ))}
              </div>
            </section>
          )}
        </div>
      </PageBody>
    </>
  );
}

function GoalCard({ title, kicker, period, goals, placeholder }: { title: string; kicker: string; period: string; goals: GoalProgress | null; placeholder: string }) {
  const op = useStore((s) => s.op);
  const { CardDecor: Decor } = useTheme();
  const [text, setText] = useState('');
  const add = () => {
    const t = text.trim();
    if (!t) return;
    void op('addGoal', period, t);
    setText('');
  };
  const total = goals?.total ?? 0;
  const done = goals?.done ?? 0;
  return (
    <section className="widget-frame relative overflow-hidden rounded-2xl border border-line/60 bg-surface">
      {Decor && <Decor id={`goal-${period}`} />}
      <header className="px-5 pt-5 pb-4">
        <div className="text-[11px] tracking-[0.12em] text-faint uppercase">{kicker}</div>
        <div className="mt-0.5 flex items-baseline gap-3">
          <h2 className="text-[22px] leading-tight font-semibold tracking-tight">{title}</h2>
          <span className="tabular ml-auto text-[13px] text-muted">{total ? done >= total ? 'All done' : <><RollNumber value={done} /> / <RollNumber value={total} /></> : ''}</span>
        </div>
        {total > 0 && (
          <div className="mt-3">
            <GoalGauge value={goals?.ratio ?? 0} height={8} />
          </div>
        )}
      </header>
      {goals?.goals.length ? (
        <div className="border-t border-line/50 px-3 py-1">
          <ItemTree items={goals.goals} rowProps={{ showDue: false, actions: ['delete'] }} />
        </div>
      ) : null}
      <div className="flex items-center gap-2 border-t border-line/50 px-5 py-2.5">
        <Icon name="plus" size={14} className="text-faint" />
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && add()}
          placeholder={placeholder}
          className="h-7 flex-1 bg-transparent text-[13px] outline-none placeholder:text-faint"
        />
      </div>
    </section>
  );
}

const WEEK_INITIAL = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

/**
 * 달력 모양 게이지: 달력처럼 생긴 칸 묶음일 뿐 날짜 표시가 아니다. 목표 달성률만큼 첫 칸부터 차오른다.
 * 오늘·기념일 같은 날짜 표시는 넣지 않는다.
 * - 경계 칸은 남은 비율만큼 왼쪽에서부터 일부만 찬다 (예: 2/3 → 31일 중 20.67칸)
 * - 목표 없는 달은 빈 칸만 흐리게, 다가올 달은 더 흐리게
 */
function MonthGauge({ month, done, total, selected, today, onPick }: { month: string; done: number; total: number; selected: boolean; today: string; onPick: () => void }) {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const days = new Date(y, m, 0).getDate();
  const lead = new Date(y, m - 1, 1).getDay();
  const ratio = total ? done / total : 0;
  // 칸 게이지는 CSS 전환이 안 되므로 값을 부드럽게 따라가게 해서 1일부터 차례로 차오르게 한다
  const fill = useTween(ratio * days, 900, true);
  const thisMonth = today.slice(0, 7);
  const future = month > thisMonth;
  const all = total > 0 && done >= total;
  return (
    <button
      type="button"
      onClick={onPick}
      title={total ? `${MONTH_LONG[m - 1]} · ${done}/${total} goals · ${Math.round(ratio * 100)}%` : `${MONTH_LONG[m - 1]} · no goals`}
      className={`flex flex-col justify-start rounded-xl border p-2.5 text-left transition-colors ${selected ? 'border-line bg-surface-2/60' : 'border-transparent hover:bg-surface-2/50'} ${!total && future ? 'opacity-50' : ''}`}
    >
      <div className="mb-2 flex items-baseline gap-1.5">
        <span className={`text-[12.5px] ${selected || month === thisMonth ? 'font-semibold text-ink' : 'text-muted'}`}>{MONTH[m - 1]}</span>
        {month === thisMonth && <span className="h-1 w-1 translate-y-[-2px] rounded-full bg-accent" />}
        <span className="tabular ml-auto text-[10.5px] text-faint">{total ? all ? 'Done' : <><RollNumber value={done} />/<RollNumber value={total} /></> : '—'}</span>
      </div>
      <div className="grid grid-cols-7 gap-[3px]">
        {WEEK_INITIAL.map((w, i) => (
          <span key={`h${i}`} className="text-center text-[8px] leading-[10px] text-faint/70">
            {w}
          </span>
        ))}
        {Array.from({ length: lead }, (_, i) => (
          <span key={`l${i}`} />
        ))}
        {Array.from({ length: days }, (_, i) => {
          const d = i + 1;
          const part = total ? Math.max(0, Math.min(1, fill - i)) : 0;
          return (
            <span
              key={d}
              className={`ycal-cell relative aspect-square overflow-hidden rounded-[2px] ${total ? '' : 'opacity-50'}`}
              data-on={part >= 1 ? '' : undefined}
            >
              {part > 0 && part < 1 && <span className="ycal-part absolute inset-y-0 left-0" style={{ width: `${part * 100}%` }} />}
            </span>
          );
        })}
      </div>
    </button>
  );
}
