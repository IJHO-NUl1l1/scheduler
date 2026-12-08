import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { categoryOf, splitReps, stripCategoryTags, type Category, type Item, type TimeStatus } from '@scheduler/core/pure';
import { useStore } from '../store';
import { addDaysStr, fmtShortDate, fmtTime, todayStr } from '../lib';
import { Icon } from './ui';
import { RollNumber } from './Motion';
import { reorderGroup, useDrag, useItemDrag } from '../drag';
import { useTheme } from '../themes';

const STATUS_BADGE: Partial<Record<TimeStatus, { label: string; cls: string }>> = {
  ongoing: { label: 'Now', cls: 'bg-accent text-on-accent' },
  soon: { label: 'Soon', cls: 'bg-soon-soft text-soon' },
  overdue: { label: 'Overdue', cls: 'bg-warn-soft text-warn' },
};

// 방금 완료로 바꾼 항목 (줄이 다른 목록으로 옮겨 다시 그려져도 반응 효과가 이어지게)
const justDone = new Map<string, number>();
const LINGER = 1200;
const lingerSubs = new Set<() => void>();

/** 방금 완료한 할 일인가: '남은 일' 목록은 체크 효과가 끝날 때까지 잠깐 남겨 둔다 */
export function justCompleted(ref: string): boolean {
  return Date.now() - (justDone.get(ref) ?? 0) < LINGER;
}

/** justCompleted를 쓰는 목록이 남겨 둔 줄을 제때 치우도록 다시 그린다 */
export function useLingerRefresh(): void {
  const [, set] = useState(0);
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined;
    const on = () => {
      clearTimeout(t);
      t = setTimeout(() => set((n) => n + 1), LINGER + 30);
    };
    lingerSubs.add(on);
    return () => {
      lingerSubs.delete(on);
      clearTimeout(t);
    };
  }, []);
}

/** 색을 정하는 태그: 화면용 항목에 붙은 값(로드맵 상속) → 자기 첫 태그 */
export function ownTag(item: Item): string | undefined {
  return (item as Item & { tag?: string }).tag ?? item.tags[0]?.toLowerCase();
}

/** 화면에 보일 글: 카테고리 태그는 빼고, 반복 표기는 칩으로 */
export function displayText(text: string, cats: readonly Category[]): { text: string; reps?: string } {
  return splitReps(stripCategoryTags(text, cats));
}

/** 할 일 글을 직접 그리는 곳(타임라인·달력·위젯)용 */
export function useItemText(): (text: string) => string {
  const cats = useStore((s) => s.categories);
  return (text) => stripCategoryTags(text, cats);
}

export function Checkbox({ item }: { item: Item }) {
  const op = useStore((s) => s.op);
  const Check = useTheme().TaskCheck;
  if (item.kind !== 'task') {
    return <span className={`mx-[3px] h-2.5 w-2.5 shrink-0 rounded-full ${item.kind === 'event' ? 'bg-event' : 'border border-faint'}`} />;
  }
  return (
    <button
      type="button"
      aria-label={item.done ? 'Mark not done' : 'Mark done'}
      onClick={(e) => {
        e.stopPropagation();
        if (!item.done) {
          justDone.set(item.ref, Date.now());
          lingerSubs.forEach((f) => f());
        } else justDone.delete(item.ref);
        void op('complete', item.ref, !item.done);
      }}
      className="flex shrink-0 rounded-[5px] hover:brightness-125"
    >
      <Check done={!!item.done} pop={Date.now() - (justDone.get(item.ref) ?? 0) < 1500} />
    </button>
  );
}

export interface RowProps {
  item: Item;
  status?: TimeStatus;
  depth?: number;
  /** 오른쪽에 날짜 표시 (밀린 할 일 등) */
  showWhere?: boolean;
  showDue?: boolean;
  /** 마우스를 올렸을 때 나오는 빠른 버튼 */
  actions?: ('today' | 'tomorrow' | 'delete')[];
  compact?: boolean;
  extra?: ReactNode;
  /** 부모가 목록에 없는 하위 항목: 앞에 ↳ 표시 */
  sub?: boolean;
  /** 끌어서 같은 부모 아래 형제끼리 순서 바꾸기 (Daily 목록) */
  reorder?: boolean;
  /** 색 태그 (부모에게 물려받은 것). 없으면 자기 태그 */
  tag?: string;
}

/** 항목 한 줄. 클릭 = 편집, 체크박스 = 완료, 끌기 = 다른 날짜/시간으로 */
export function ItemRow({ item, status, depth = 0, showWhere, showDue = true, actions = ['tomorrow', 'delete'], compact, extra, sub, reorder, tag }: RowProps) {
  const { op, edit, editing } = useStore();
  const cats = useStore((s) => s.categories);
  const cat = categoryOf(ownTag(item) ?? tag, cats);
  const shown = displayText(item.text, cats);
  const roadmapItem = item.file.startsWith('Roadmap/');
  const flash = useStore((s) => s.highlight.has(item.ref));
  const today = todayStr();
  const done = (item.kind === 'task' && item.done) || status === 'ended';
  const time = fmtTime(item);
  const badge = status ? STATUS_BADGE[status] : undefined;
  const selected = editing?.ref === item.ref;
  const dueSoon = item.due && !done ? item.due <= addDaysStr(today, 2) : false;
  const drag = useItemDrag(item);
  const lifted = useDrag((s) => s.item?.ref === item.ref);
  // 순서 바꾸기: 끌고 있는 항목이 같은 묶음이면 이 줄 위/아래에 놓일 자리 선을 그린다
  const group = reorderGroup(item);
  // 다른 날의 항목은 옮겨서 끼우므로, 맨 위 줄이면 자리 선을 그린다
  const mark = useDrag((s) =>
    reorder && s.item && s.item.ref !== item.ref && s.target?.kind === 'reorder' && s.target.ref === item.ref && (reorderGroup(s.item) === group || (s.item.fileDate !== item.fileDate && item.parentLine == null))
      ? s.target.position
      : null,
  );

  return (
    <div
      role="button"
      tabIndex={0}
      {...drag}
      {...(reorder ? { 'data-drop': 'reorder', 'data-ref': item.ref, 'data-group': group, 'data-date': item.fileDate ?? '' } : {})}
      onClick={() => edit(item)}
      onKeyDown={(e) => e.key === 'Enter' && edit(item)}
      className={`group flex cursor-pointer touch-none items-center gap-2.5 rounded-lg pr-1.5 transition-colors select-none ${lifted ? 'opacity-30 outline-1 outline-dashed outline-accent/60' : ''} ${compact ? 'py-1' : 'py-[7px]'} ${
        selected ? 'bg-hover' : status === 'ongoing' ? 'bg-accent-soft' : 'hover:bg-surface-2'
      } ${flash ? 'flash' : ''} ${cat ? 'cat-row' : ''}`}
      style={{ paddingLeft: 8 + depth * 20, position: 'relative', ...(cat ? ({ '--cat': cat.color } as CSSProperties) : {}) }}
      title={cat ? cat.name : undefined}
    >
      {cat && <span className={`cat-bar ${done ? 'opacity-40' : ''}`} aria-hidden />}
      {mark && <span className={`pointer-events-none absolute right-1 left-1 h-[2px] rounded-full bg-accent ${mark === 'before' ? '-top-px' : '-bottom-px'}`} />}
      {sub && (
        <span title="Subtask" className="-mr-1 shrink-0 text-faint">
          <svg viewBox="0 0 12 12" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M3 2v4.5h6M7 4.5l2 2-2 2" />
          </svg>
        </span>
      )}
      <Checkbox item={item} />
      {time && <span className={`tabular shrink-0 text-[12px] ${item.kind === 'task' ? 'text-muted' : 'text-event'} ${done ? 'opacity-40' : ''}`}>{time}</span>}
      <span className={`min-w-0 flex-1 truncate text-[13.5px] ${done ? 'text-faint line-through decoration-faint' : 'text-ink'}`}>
        {item.priority === 'highest' || item.priority === 'high' ? <span className="mr-1 font-bold text-warn">{item.priority === 'highest' ? '!!' : '!'}</span> : null}
        {shown.text}
      </span>
      {shown.reps && <span className={`reps-chip tabular shrink-0 ${done ? 'opacity-50' : ''}`}>{shown.reps}</span>}
      {extra}
      {roadmapItem && item.scheduled && !done && <span className="shrink-0 text-[11px] text-faint" title="Scheduled">{fmtShortDate(item.scheduled, today)}</span>}
      {showWhere && <span className="shrink-0 text-[11px] text-faint">{item.fileDate ? fmtShortDate(item.fileDate, today) : roadmapItem ? 'Roadmap' : 'Inbox'}</span>}
      {showDue && item.due && <span className={`shrink-0 text-[11px] ${dueSoon ? 'text-warn' : 'text-faint'}`}>~{fmtShortDate(item.due, today)}</span>}
      {badge && <span className={`shrink-0 rounded px-1.5 py-px text-[10px] font-medium ${badge.cls}`}>{badge.label}</span>}

      {!done && actions.length > 0 && (
        <span className="hidden shrink-0 items-center gap-0.5 group-hover:flex" onClick={(e) => e.stopPropagation()}>
          {actions.includes('today') && item.kind === 'task' && item.fileDate !== today && <Quick onClick={() => void op('move', item.ref, today)}>Today</Quick>}
          {actions.includes('tomorrow') && <Quick onClick={() => void op('move', item.ref, addDaysStr(item.fileDate && item.fileDate > today ? item.fileDate : today, 1))}>Tomorrow</Quick>}
          {actions.includes('delete') && (
            <button type="button" title="Delete (undo available)" onClick={() => void op('remove', item.ref)} className="rounded p-1 text-faint hover:bg-hover hover:text-warn">
              <Icon name="trash" size={13} />
            </button>
          )}
        </span>
      )}
    </div>
  );
}

function Quick({ children, onClick }: { children: ReactNode; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="rounded px-1.5 py-0.5 text-[11px] text-muted hover:bg-hover hover:text-ink">
      {children}
    </button>
  );
}

/**
 * 부모-하위 구조로 그리기.
 * - 하위 항목은 부모 체크박스 아래에서 내려오는 세로 줄과 꺾인 가지로 이어진다
 * - 부모에는 하위 진행(1/3) 칩: 누르면 하위를 접고 편다
 * - 부모가 목록에 없는 하위 항목은 ↳ 표시로 하위임을 알린다
 */
export function ItemTree({ items, statusOf, rowProps }: { items: Item[]; statusOf?: (i: Item) => TimeStatus | undefined; rowProps?: Omit<RowProps, 'item' | 'status' | 'depth'> }) {
  const [folded, setFolded] = useState<Set<string>>(() => new Set());
  const key = (file: string, line: number) => `${file}#${line}`;
  const inList = new Set(items.map((i) => key(i.file, i.line)));
  const children = new Map<string, Item[]>();
  for (const i of items) {
    if (i.parentLine !== undefined && inList.has(key(i.file, i.parentLine))) {
      const k = key(i.file, i.parentLine);
      children.set(k, [...(children.get(k) ?? []), i].sort((a, b) => a.line - b.line));
    }
  }
  const toggle = (ref: string) =>
    setFolded((f) => {
      const n = new Set(f);
      if (n.has(ref)) n.delete(ref);
      else n.add(ref);
      return n;
    });
  const render = (i: Item, depth: number, orphan = false, inherited?: string): ReactNode => {
    const tag = ownTag(i) ?? inherited;
    const kids = children.get(key(i.file, i.line)) ?? [];
    const tasks = kids.filter((c) => c.kind === 'task');
    const closed = folded.has(i.ref);
    const chip = kids.length ? (
      <button
        type="button"
        title={closed ? 'Show subtasks' : 'Hide subtasks'}
        onClick={(e) => {
          e.stopPropagation();
          toggle(i.ref);
        }}
        className="flex shrink-0 items-center gap-0.5 rounded-md border border-line/70 px-1.5 py-px text-[10.5px] text-muted hover:border-faint hover:text-ink"
      >
        <Icon name="right" size={10} strokeWidth={2.2} className={`transition-transform ${closed ? '' : 'rotate-90'}`} />
        <span className="tabular">{tasks.length ? <><RollNumber value={tasks.filter((c) => c.done).length} />/<RollNumber value={tasks.length} /></> : <RollNumber value={kids.length} />}</span>
      </button>
    ) : null;
    return (
      <div key={i.ref}>
        <div className={depth > 0 ? 'relative before:absolute before:top-1/2 before:-left-px before:h-px before:w-2.5 before:bg-faint/50' : ''}>
          <ItemRow item={i} status={statusOf?.(i)} depth={0} sub={orphan} {...rowProps} {...(tag ? { tag } : {})} extra={<>{chip}{rowProps?.extra}</>} />
        </div>
        {kids.length > 0 && !closed && <div className="ml-[15px] border-l border-faint/50 pl-2.5">{kids.map((c) => render(c, depth + 1, false, tag))}</div>}
      </div>
    );
  };
  return <>{items.filter((i) => i.parentLine === undefined || !inList.has(key(i.file, i.parentLine))).map((i) => render(i, 0, i.parentLine !== undefined))}</>;
}
