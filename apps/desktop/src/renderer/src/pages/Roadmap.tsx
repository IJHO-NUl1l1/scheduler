import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { categoryOf, formatCadence, parseCadence, type Category, type Item } from '@scheduler/core/pure';
import type { RoadmapEntry, RoadmapHeadingView, RoadmapSectionView, RoutineView } from '@scheduler/core';
import { useStore } from '../store';
import { PageBody, PageHeader } from '../components/Shell';
import { QuickAdd } from '../components/QuickAdd';
import { ItemTree, displayText, justCompleted, useLingerRefresh } from '../components/ItemRow';
import { Timeline } from '../components/Timeline';
import { Card, Icon } from '../components/ui';
import { EVERYDAY_DATE, useIsOver } from '../drag';
import { fmtShortDate, statusFor, todayStr, useNow } from '../lib';

/**
 * Roadmap: 날짜 없는 계획 전체 (docs/vault-format.md "Roadmap").
 * 왼쪽: 섹션 카드. 카드 안에 할 일을 바로 넣거나(그냥 줄), 하위 그룹 박스를 만들어 그 안에 넣는다.
 *       하위 그룹은 접힌 상태로 한 줄(이름 · 상태 · 진행 · 다음 할 일), 누르면 펼친다. 이름은 눌러서 바로 고친다.
 * 오른쪽: Every Day — Daily처럼 목록 + 시간표. 끌어서 시간·순서를 정하고, 로드맵 할 일을 놓으면 루틴이 된다.
 */

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const fmtTarget = (t: string) => {
  const [y, m] = t.split('-');
  return `${MONTHS[Number(m) - 1] ?? m}${Number(y) !== new Date().getFullYear() ? ` '${y!.slice(2)}` : ''}`;
};
const catStyle = (c?: Category) => (c ? ({ '--cat': c.color } as CSSProperties) : undefined);
type RowActions = ('today' | 'tomorrow' | 'delete')[];
const ROW = { actions: ['today', 'tomorrow', 'delete'] as RowActions, compact: true };

/** 펼친 하위 그룹: 이 기기에만 기억 (없어도 동작). 기본은 접힘 */
function useOpen(): [Set<string>, (key: string, open?: boolean) => void] {
  const [set, setSet] = useState<Set<string>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem('roadmapOpen') ?? '[]') as string[]);
    } catch {
      return new Set();
    }
  });
  const toggle = (key: string, open?: boolean) =>
    setSet((s) => {
      const n = new Set(s);
      if (open ?? !n.has(key)) n.add(key);
      else n.delete(key);
      try {
        localStorage.setItem('roadmapOpen', JSON.stringify([...n]));
      } catch {
        // 저장 못 해도 이번 화면에서는 동작
      }
      return n;
    });
  return [set, toggle];
}

export function Roadmap() {
  const { roadmap, inbox, categories, roadmapFilter, setRoadmapFilter } = useStore();
  const [open, toggle] = useOpen();
  useLingerRefresh();
  const sections = roadmap?.sections ?? [];

  return (
    <>
      <PageHeader title="Roadmap" />
      <PageBody>
        <div className="mx-auto grid max-w-[1360px] items-start gap-5 px-6 pt-4 pb-10 lg:grid-cols-[minmax(0,1fr)_360px]">
          <div className="min-w-0 space-y-4">
            <div className="flex flex-wrap items-center gap-1.5">
              {categories.length > 0 && (
                <>
                  <FilterChip on={roadmapFilter === null} onClick={() => setRoadmapFilter(null)}>
                    All
                  </FilterChip>
                  {categories.map((c) => (
                    <FilterChip key={c.tag} on={roadmapFilter === c.tag} cat={c} onClick={() => setRoadmapFilter(roadmapFilter === c.tag ? null : c.tag)}>
                      {c.name}
                    </FilterChip>
                  ))}
                </>
              )}
              <CategoryEditor />
            </div>
            {sections.map((s) => (
              <SectionCard key={s.file} section={s} filter={roadmapFilter} open={open} toggle={toggle} />
            ))}
            <NewSection empty={roadmap !== null && !sections.length} />
            <InboxCard items={inbox} />
          </div>
          <EveryDayPanel />
        </div>
      </PageBody>
    </>
  );
}

function FilterChip({ on, cat, onClick, children }: { on: boolean; cat?: Category; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      style={catStyle(cat)}
      className={`flex items-center gap-1.5 rounded-full border px-2.5 py-[3px] text-[12px] transition-colors ${on ? 'border-transparent bg-hover text-ink' : 'border-line text-muted hover:text-ink'}`}
    >
      {cat && <span className="cat-dot" />}
      {children}
    </button>
  );
}

// ── 거르기·세기 ──

/** 카테고리로 거르기: 최상위가 맞으면 하위까지 함께 */
function byFilter(items: RoadmapEntry[], filter: string | null): RoadmapEntry[] {
  if (!filter) return items;
  const keep = new Set<number>();
  return items.filter((i) => {
    const ok = i.parentLine === undefined ? i.tag === filter : keep.has(i.parentLine);
    if (ok) keep.add(i.line);
    return ok;
  });
}

function headingHas(h: RoadmapHeadingView, filter: string | null): boolean {
  if (!filter || h.tag === filter) return true;
  return h.items.some((i) => i.tag === filter) || h.children.some((c) => headingHas(c, filter));
}

/** 하위 그룹의 할 일 전부 (소제목 포함, 파일 순서) */
function allItems(h: RoadmapHeadingView): RoadmapEntry[] {
  return [...h.items, ...h.children.flatMap(allItems)];
}

const topTasks = (items: RoadmapEntry[]) => items.filter((i) => i.parentLine === undefined && i.kind === 'task');
const keepShown = (showDone: boolean) => (i: RoadmapEntry) => showDone || !(i.kind === 'task' && i.done) || justCompleted(i.ref);

/** 다음 할 일: 꺼낸 것(날짜 있는 것) 먼저, 없으면 위에서 첫 미완료 */
function nextOf(items: RoadmapEntry[]): RoadmapEntry | undefined {
  const open = topTasks(items).filter((i) => !i.done);
  return open.filter((i) => i.scheduled).sort((a, b) => (a.scheduled ?? '').localeCompare(b.scheduled ?? ''))[0] ?? open[0];
}

function Bar({ done, total, cat }: { done: number; total: number; cat?: Category | undefined }) {
  const pct = total ? Math.round((done / total) * 100) : 0;
  return (
    <span className="flex shrink-0 items-center gap-2">
      <span className="h-1 w-14 overflow-hidden rounded-full bg-surface-2">
        <span className="progress-fill block h-full rounded-full" style={{ width: `${pct}%`, background: cat?.color ?? 'var(--color-accent)' }} />
      </span>
      <span className="tabular w-9 text-right text-[11.5px] text-muted">
        {done}/{total}
      </span>
    </span>
  );
}

/** 누르면 바로 입력칸이 되는 제목. Enter·바깥 클릭이면 저장, Esc면 취소 */
function EditableTitle({ value, onSave, className }: { value: string; onSave: (v: string) => Promise<unknown>; className: string }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  if (!editing) {
    return (
      <span
        role="button"
        tabIndex={0}
        title="Click to rename"
        onClick={(e) => {
          e.stopPropagation();
          setEditing(true);
        }}
        onKeyDown={(e) => e.key === 'Enter' && setEditing(true)}
        className={`min-w-0 cursor-text truncate rounded px-1 -mx-1 hover:bg-hover ${className}`}
      >
        {value}
      </span>
    );
  }
  const done = async (save: boolean) => {
    setEditing(false);
    const v = text.trim();
    if (save && v && v !== value) await onSave(v);
    else setText(value);
  };
  return (
    <input
      autoFocus
      value={text}
      onFocus={(e) => e.target.select()}
      onClick={(e) => e.stopPropagation()}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => void done(true)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) (e.target as HTMLInputElement).blur();
        if (e.key === 'Escape') void done(false);
      }}
      className={`min-w-0 flex-1 rounded bg-surface-2 px-1 -mx-1 outline-none ${className}`}
    />
  );
}

// ── 섹션 카드 ──

function SectionCard({ section: s, filter, open, toggle }: { section: RoadmapSectionView; filter: string | null; open: Set<string>; toggle: (k: string, open?: boolean) => void }) {
  const { categories, op } = useStore();
  const [showDone, setShowDone] = useState(false);
  const [focusGroup, setFocusGroup] = useState<string | null>(null);
  const groups = s.headings.filter((h) => headingHas(h, filter));
  const loose = byFilter(s.items, filter);
  if (filter && !groups.length && !loose.length && s.tag !== filter) return null;
  const looseShown = loose.filter(keepShown(showDone));
  const looseDone = topTasks(loose).filter((i) => i.done).length;
  const cat = categoryOf(s.tag, categories);
  const key = (h: RoadmapHeadingView) => `${s.file}>${h.name}`;

  return (
    <section className="rounded-xl border border-line bg-surface">
      <header className="flex items-center gap-2 px-4 pt-3 pb-1">
        {cat && <span className="cat-dot" style={catStyle(cat)} />}
        <EditableTitle value={s.name} onSave={(v) => op('renameSection', s.name, v)} className="text-[15px] font-semibold text-ink" />
        <span className="flex-1" />
        <span className="tabular text-[11.5px] text-faint">
          {s.done}/{s.total}
        </span>
        <SectionMenu section={s} />
      </header>
      <div className="space-y-1.5 px-2.5 pb-2.5">
        {looseShown.length > 0 && <ItemTree items={looseShown} rowProps={ROW} />}
        {groups.map((h) => (
          <SubGroup
            key={h.line}
            section={s}
            heading={h}
            filter={filter}
            open={open.has(key(h))}
            onToggle={() => toggle(key(h))}
            autoFocus={focusGroup === h.name}
          />
        ))}
        <SectionAdd
          section={s.name}
          right={
            looseDone > 0 ? (
              <button type="button" onClick={() => setShowDone((v) => !v)} className="shrink-0 text-[11px] text-faint hover:text-ink">
                {showDone ? 'Hide done' : `${looseDone} done`}
              </button>
            ) : null
          }
          onGroup={(name) => {
            toggle(`${s.file}>${name}`, true);
            setFocusGroup(name);
          }}
        />
      </div>
    </section>
  );
}

/**
 * 카드 맨 아래 추가 줄. 오른쪽 Task | Group 으로 무엇을 넣을지 고른다 (Tab으로도 바꾼다).
 * Task: 카드에 바로 넣기. Group: 하위 그룹 박스를 만들고 펼쳐서 그 안 입력칸으로 옮겨 간다.
 */
function SectionAdd({ section, right, onGroup }: { section: string; right?: ReactNode; onGroup: (name: string) => void }) {
  const op = useStore((s) => s.op);
  const [mode, setMode] = useState<'task' | 'group'>('task');
  const [text, setText] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const submit = async () => {
    const t = text.trim();
    if (!t) return;
    if (mode === 'task') {
      if (await op('addRoadmapItem', section, null, null, t)) setText('');
      return;
    }
    if (await op('addHeading', section, t, null)) {
      setText('');
      setMode('task');
      onGroup(t);
    }
  };
  return (
    <div className="flex items-center gap-2 rounded-lg px-2 py-0.5 text-faint focus-within:bg-surface-2">
      <Icon name={mode === 'task' ? 'plus' : 'folder'} size={12} className="ml-[3px] shrink-0" />
      <input
        ref={input}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Tab' && !e.shiftKey) {
            e.preventDefault();
            setMode((m) => (m === 'task' ? 'group' : 'task'));
          }
          if (e.key === 'Escape') setText('');
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) void submit();
        }}
        placeholder={mode === 'task' ? 'Add a task' : 'New group name — 안에 할 일을 묶어요'}
        className="h-7 min-w-0 flex-1 bg-transparent text-[12.5px] text-ink outline-none placeholder:text-faint"
      />
      {right}
      <span className="flex shrink-0 rounded-md bg-surface-2 p-0.5 text-[11px]" title="Tab으로도 바꿔요">
        {(['task', 'group'] as const).map((m) => (
          <button
            key={m}
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              setMode(m);
              input.current?.focus();
            }}
            className={`rounded px-1.5 py-px ${mode === m ? 'bg-hover text-ink' : 'text-faint hover:text-ink'}`}
          >
            {m === 'task' ? 'Task' : 'Group'}
          </button>
        ))}
      </span>
    </div>
  );
}

type GroupStatus = 'empty' | 'todo' | 'doing' | 'done' | 'paused';
const STATUS_LABEL: Record<GroupStatus, string> = { empty: 'Empty', todo: 'Not started', doing: 'In progress', done: 'Done', paused: 'Paused' };
const STATUS_CLS: Record<GroupStatus, string> = {
  empty: 'text-faint',
  todo: 'text-muted',
  doing: 'bg-accent-soft text-accent',
  done: 'bg-ok-soft text-ok',
  paused: 'text-faint',
};

function statusOf(h: RoadmapHeadingView, done: number, total: number): GroupStatus {
  if (h.paused) return 'paused';
  if (!total) return 'empty';
  if (done === total) return 'done';
  return done ? 'doing' : 'todo';
}

/** 하위 그룹 박스: 접힘 = 한 줄 + 다음 할 일, 펼침 = 할 일(소제목은 작은 이름표) + 추가 줄 */
function SubGroup({
  section,
  heading: h,
  filter,
  open,
  onToggle,
  autoFocus,
}: {
  section: RoadmapSectionView;
  heading: RoadmapHeadingView;
  filter: string | null;
  open: boolean;
  onToggle: () => void;
  autoFocus: boolean;
}) {
  const { categories, op } = useStore();
  const [showDone, setShowDone] = useState(false);
  const items = byFilter(allItems(h), filter && h.tag === filter ? null : filter);
  const tasks = topTasks(items);
  const done = tasks.filter((i) => i.done).length;
  const status = statusOf(h, done, tasks.length);
  const next = nextOf(items);
  const cat = categoryOf(h.tag, categories);
  const inSet = new Set(items.map((i) => i.ref));
  const part = (list: RoadmapEntry[]) => list.filter((i) => inSet.has(i.ref)).filter(keepShown(showDone));
  const subs = h.children;
  const lastSub = subs[subs.length - 1];

  return (
    <div className={`rounded-lg border transition-colors ${open ? 'border-line bg-surface-2/40' : 'border-line/60 hover:border-line'} ${h.paused ? 'opacity-60' : ''}`}>
      <div role="button" tabIndex={0} onClick={onToggle} onKeyDown={(e) => e.key === 'Enter' && onToggle()} className="flex cursor-pointer items-start gap-2 px-2.5 py-2">
        <Icon name="right" size={11} strokeWidth={2.2} className={`mt-[4px] shrink-0 text-faint transition-transform ${open ? 'rotate-90' : ''}`} />
        <span className="mt-[5px] h-2 w-2 shrink-0 rounded-full" style={{ background: cat?.color ?? 'var(--color-faint)' }} />
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-2">
            <EditableTitle value={h.name} onSave={(v) => op('updateHeading', section.name, h.name, null, { name: v })} className="text-[13.5px] font-medium text-ink" />
            {h.target && <span className="shrink-0 text-[11px] text-faint">{fmtTarget(h.target)}</span>}
            <StatusChip status={status} onPause={(p) => op('updateHeading', section.name, h.name, null, { paused: p })} />
          </span>
          {!open && next && (
            <span className="mt-0.5 block truncate text-[12px] text-muted">
              {displayText(next.text, categories).text}
              {next.scheduled && <span className="ml-1.5 text-faint">· {fmtShortDate(next.scheduled, todayStr())}</span>}
            </span>
          )}
        </span>
        <span className="mt-[3px]">
          <Bar done={done} total={tasks.length} cat={cat} />
        </span>
      </div>
      {open && (
        <div className="px-1.5 pb-1.5">
          {part(h.items).length > 0 && <ItemTree items={part(h.items)} rowProps={ROW} />}
          {subs.map((c) => {
            const list = part(allItems(c));
            if (!list.length) return null;
            return (
              <div key={c.line} className="mt-1.5">
                <div className="px-2 pb-0.5 text-[11px] font-medium text-faint">
                  {c.name}
                  {c.target && <span className="ml-1.5 font-normal">{fmtTarget(c.target)}</span>}
                </div>
                <ItemTree items={list} rowProps={ROW} />
              </div>
            );
          })}
          <AddItemLine
            section={section.name}
            heading={h.name}
            sub={lastSub?.name ?? null}
            autoFocus={autoFocus}
            placeholder={lastSub ? `Add to ${lastSub.name}` : `Add to ${h.name}`}
            right={
              <>
                {done > 0 && (
                  <button type="button" onClick={() => setShowDone((v) => !v)} className="shrink-0 text-[11px] text-faint hover:text-ink">
                    {showDone ? 'Hide done' : `${done} done`}
                  </button>
                )}
                <HeadingSettings section={section.name} heading={h.name} sub={null} view={h} />
              </>
            }
          />
        </div>
      )}
    </div>
  );
}

/** 상태 칩: 진행에 따라 자동(Not started·In progress·Done), 누르면 Paused로 바꾸거나 되돌리기 */
function StatusChip({ status, onPause }: { status: GroupStatus; onPause: (paused: boolean) => Promise<unknown> }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  if (status === 'empty') return null;
  return (
    <>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setAnchor(anchor ? null : e.currentTarget);
        }}
        className={`shrink-0 rounded px-1.5 py-px text-[10.5px] font-medium ${STATUS_CLS[status]} hover:brightness-125`}
      >
        {STATUS_LABEL[status]}
      </button>
      {anchor && (
        <Popover anchor={anchor} onClose={() => setAnchor(null)} width={190}>
          <div onClick={(e) => e.stopPropagation()} className="space-y-1">
            <button
              type="button"
              data-on={status !== 'paused' ? '' : undefined}
              onClick={() => void onPause(false).then(() => setAnchor(null))}
              className="settings-opt block w-full rounded-md border px-2 py-1 text-left text-[12px]"
            >
              Auto <span className="text-faint">— 진행에 따라</span>
            </button>
            <button
              type="button"
              data-on={status === 'paused' ? '' : undefined}
              onClick={() => void onPause(true).then(() => setAnchor(null))}
              className="settings-opt block w-full rounded-md border px-2 py-1 text-left text-[12px]"
            >
              Paused <span className="text-faint">— 자동 꺼내기 멈춤</span>
            </button>
          </div>
        </Popover>
      )}
    </>
  );
}

/** 하위 그룹 안의 추가 줄 (Enter로 계속 넣기) */
function AddItemLine({ section, heading, sub, placeholder, right, autoFocus }: { section: string; heading: string | null; sub: string | null; placeholder: string; right?: ReactNode; autoFocus?: boolean }) {
  const [text, setText] = useState('');
  const op = useStore((s) => s.op);
  return (
    <div className="flex items-center gap-2 rounded-lg px-2 py-0.5 text-faint focus-within:bg-surface-2">
      <Icon name="plus" size={12} className="ml-[3px] shrink-0" />
      <input
        autoFocus={autoFocus}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={async (e) => {
          if (e.key === 'Escape') setText('');
          if (e.key === 'Enter' && !e.nativeEvent.isComposing && text.trim()) {
            if (await op('addRoadmapItem', section, heading, sub, text.trim())) setText('');
          }
        }}
        placeholder={placeholder}
        className="h-7 min-w-0 flex-1 bg-transparent text-[12.5px] text-ink outline-none placeholder:text-faint"
      />
      {right}
    </div>
  );
}

/** 섹션 ⋯ 메뉴: 색(카테고리), 삭제 */
function SectionMenu({ section: s }: { section: RoadmapSectionView }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const { categories, op, ask } = useStore();
  return (
    <>
      <button type="button" title="Section menu" onClick={(e) => setAnchor(anchor ? null : e.currentTarget)} className="rounded px-1 text-[15px] leading-none text-faint hover:bg-hover hover:text-ink">
        ⋯
      </button>
      {anchor && (
        <Popover anchor={anchor} onClose={() => setAnchor(null)} width={250}>
          <Field label="Color">
            <div className="flex flex-wrap gap-1">
              <button type="button" onClick={() => void op('updateSection', s.name, { tags: [] })} className={`rounded-full px-2 py-0.5 text-[11.5px] ${!s.tags.length ? 'bg-hover text-ink' : 'text-faint hover:text-ink'}`}>
                None
              </button>
              {categories.map((c) => (
                <button key={c.tag} type="button" style={catStyle(c)} onClick={() => void op('updateSection', s.name, { tags: [c.tag] })} className={`flex items-center gap-1 rounded-full px-2 py-0.5 text-[11.5px] ${s.tags[0] === c.tag ? 'bg-hover text-ink' : 'text-muted hover:text-ink'}`}>
                  <span className="cat-dot" />
                  {c.name}
                </button>
              ))}
            </div>
          </Field>
          <button
            type="button"
            onClick={async () => {
              setAnchor(null);
              if (await ask({ title: `'${s.name}' 섹션을 지울까요?`, body: `할 일 ${s.total}개가 함께 지워져요. 이미 날짜로 꺼낸 할 일은 남아요. 바로 되돌릴 수 있어요.`, ok: 'Delete', danger: true })) {
                void op('deleteSection', s.name);
              }
            }}
            className="mt-1 flex w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-[12px] text-faint hover:bg-hover hover:text-warn"
          >
            <Icon name="trash" size={12} />
            Delete section
          </button>
        </Popover>
      )}
    </>
  );
}

/** 새 섹션: 평소에는 작은 버튼, 누르면 이름 입력 */
function NewSection({ empty }: { empty: boolean }) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState('');
  const op = useStore((s) => s.op);
  useEffect(() => setEditing((v) => v || empty), [empty]);
  const submit = async () => {
    if (!name.trim()) return;
    if (await op('addSection', { name: name.trim() })) {
      setName('');
      setEditing(false);
    }
  };
  if (!editing) {
    return (
      <button type="button" onClick={() => setEditing(true)} className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-dashed border-line px-4 py-2.5 text-[12.5px] text-faint hover:text-ink">
        <Icon name="plus" size={13} />
        New section
      </button>
    );
  }
  return (
    <div className="rounded-xl border border-dashed border-line px-4 py-3">
      {empty && <p className="mb-2 text-[12.5px] leading-relaxed text-muted">공부·운동처럼 큰 분류를 만들어요. Claude에게 링크를 주고 정리해 달라고 해도 돼요.</p>}
      <input
        autoFocus={!empty}
        value={name}
        onChange={(e) => setName(e.target.value)}
        onBlur={() => !name && !empty && setEditing(false)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) void submit();
          if (e.key === 'Escape' && !empty) setEditing(false);
        }}
        placeholder="New section name (공부, 운동, 읽을 책…)"
        className="h-7 w-full bg-transparent text-[13px] outline-none placeholder:text-faint"
      />
    </div>
  );
}

// ── 작은 팝오버 ──

function Popover({ anchor, onClose, children, width = 260 }: { anchor: HTMLElement | null; onClose: () => void; children: ReactNode; width?: number }) {
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    if (!anchor) return;
    const r = anchor.getBoundingClientRect();
    const h = box.current?.offsetHeight ?? 200;
    const below = r.bottom + 6 + h <= window.innerHeight - 8;
    setPos({ left: Math.max(8, Math.min(r.right - width, window.innerWidth - width - 8)), top: below ? r.bottom + 6 : Math.max(8, r.top - 6 - h) });
  }, [anchor, width]);
  useEffect(() => {
    const down = (e: PointerEvent) => {
      const t = e.target as Node;
      if (box.current?.contains(t) || anchor?.contains(t)) return;
      // 시간 고르기 등 body에 뜬 다른 팝업 안 클릭은 무시
      if ((t as HTMLElement).closest?.('.time-pop')) return;
      onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopImmediatePropagation();
        onClose();
      }
    };
    document.addEventListener('pointerdown', down, true);
    window.addEventListener('keydown', key, true);
    return () => {
      document.removeEventListener('pointerdown', down, true);
      window.removeEventListener('keydown', key, true);
    };
  }, [anchor, onClose]);
  return createPortal(
    <div ref={box} className="settings-panel pop-in fixed z-[90] rounded-xl p-3 text-[12.5px] shadow-xl" style={{ width, left: pos?.left ?? -9999, top: pos?.top ?? -9999 }}>
      {children}
    </div>,
    document.body,
  );
}

function CategoryEditor() {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const { categories, op } = useStore();
  const [name, setName] = useState('');
  const [tag, setTag] = useState('');
  const add = async () => {
    const t = tag.trim() || name.trim();
    if (!t) return;
    if (await op('upsertCategory', { tag: t.replace(/\s+/g, '-'), name: name.trim() || t })) {
      setName('');
      setTag('');
    }
  };
  return (
    <>
      <button type="button" onClick={(e) => setAnchor(anchor ? null : e.currentTarget)} title="Edit categories" className="flex items-center rounded-full border border-dashed border-line px-2 py-[3px] text-[12px] text-faint hover:text-ink">
        <Icon name="settings" size={12} />
      </button>
      {anchor && (
        <Popover anchor={anchor} onClose={() => setAnchor(null)} width={300}>
          <div className="settings-label mb-2 text-[11px] tracking-[0.06em] uppercase">Categories</div>
          <div className="space-y-1">
            {categories.map((c) => (
              <CategoryRow key={c.tag} cat={c} />
            ))}
            {!categories.length && <div className="py-1 text-faint">아직 없어요.</div>}
          </div>
          <div className="mt-3 flex items-center gap-1.5">
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Name" className="settings-input h-7 min-w-0 flex-1 rounded-md px-2 outline-none" />
            <input value={tag} onChange={(e) => setTag(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void add()} placeholder="tag" className="settings-input h-7 w-24 rounded-md px-2 outline-none" />
            <button type="button" onClick={() => void add()} className="settings-btn h-7 rounded-md px-2.5">
              Add
            </button>
          </div>
          <p className="mt-2 text-[11px] leading-relaxed text-faint">할 일·제목·섹션에 #tag를 붙이면 그 색이 돼요. 제목·섹션 색은 아래 항목이 물려받아요.</p>
        </Popover>
      )}
    </>
  );
}

function CategoryRow({ cat }: { cat: Category }) {
  const op = useStore((s) => s.op);
  const [name, setName] = useState(cat.name);
  useEffect(() => setName(cat.name), [cat.name]);
  return (
    <div className="flex items-center gap-2">
      <label className="relative h-5 w-5 shrink-0 cursor-pointer overflow-hidden rounded-full border border-line" style={{ background: cat.color }} title="Color">
        <input type="color" value={cat.color} onChange={(e) => void op('upsertCategory', { tag: cat.tag, color: e.target.value })} className="absolute inset-0 cursor-pointer opacity-0" />
      </label>
      <input
        value={name}
        onChange={(e) => setName(e.target.value)}
        onBlur={() => name.trim() && name !== cat.name && void op('upsertCategory', { tag: cat.tag, name: name.trim() })}
        onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
        className="h-7 min-w-0 flex-1 rounded-md bg-transparent px-1.5 text-ink outline-none hover:bg-surface-2 focus:bg-surface-2"
      />
      <span className="text-[11px] text-faint">#{cat.tag}</span>
      <button type="button" title="Delete category" onClick={() => void op('removeCategory', cat.tag)} className="rounded p-1 text-faint hover:text-warn">
        <Icon name="trash" size={12} />
      </button>
    </div>
  );
}

const DAY_OPTS: [string, string][] = [
  ['', 'Every day'],
  ['평일', 'Weekdays'],
  ['주말', 'Weekends'],
];

function HeadingSettings({ section, heading, sub, view }: { section: string; heading: string; sub: string | null; view: RoadmapHeadingView }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const { categories, op } = useStore();
  const save = (patch: Parameters<typeof op<'updateHeading'>>[4]) => op('updateHeading', section, heading, sub, patch);
  const cad = view.meta.cadence;
  const dayKey = !cad ? '' : cad.days.join() === '1,2,3,4,5' ? '평일' : cad.days.join() === '0,6' ? '주말' : cad.days.length ? 'custom' : '';
  const [tpl, setTpl] = useState(view.meta.template?.join(', ') ?? '');
  const [src, setSrc] = useState(view.meta.source ?? '');
  useEffect(() => {
    setTpl(view.meta.template?.join(', ') ?? '');
    setSrc(view.meta.source ?? '');
  }, [view.meta.template, view.meta.source]);

  return (
    <>
      <button type="button" title="Heading settings" onClick={(e) => setAnchor(anchor ? null : e.currentTarget)} className="rounded p-1 text-faint hover:bg-hover hover:text-ink">
        <Icon name="settings" size={12} />
      </button>
      {anchor && (
        <Popover anchor={anchor} onClose={() => setAnchor(null)} width={290}>
          <div className="settings-label mb-2 text-[11px] tracking-[0.06em] uppercase">{view.name}</div>

          <Field label="Category">
            <div className="flex flex-wrap gap-1">
              <button type="button" onClick={() => void save({ tags: [] })} className={`rounded-full px-2 py-0.5 text-[11.5px] ${!view.tags.length ? 'bg-hover text-ink' : 'text-faint hover:text-ink'}`}>
                {view.tag && !view.tags.length ? 'Inherited' : 'None'}
              </button>
              {categories.map((c) => (
                <button key={c.tag} type="button" style={catStyle(c)} onClick={() => void save({ tags: [c.tag] })} className={`flex items-center gap-1 rounded-full px-2 py-0.5 text-[11.5px] ${view.tags[0] === c.tag ? 'bg-hover text-ink' : 'text-muted hover:text-ink'}`}>
                  <span className="cat-dot" />
                  {c.name}
                </button>
              ))}
            </div>
          </Field>

          <Field label="Target month">
            <input type="month" value={view.target?.slice(0, 7) ?? ''} onChange={(e) => void save({ target: e.target.value || null })} className="settings-input h-7 rounded-md px-2 outline-none" />
          </Field>

          <Field label="Auto schedule">
            <div className="flex items-center gap-1.5">
              <select
                value={cad?.perDay ?? 0}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  void save({ cadence: n ? formatCadence({ perDay: n, days: cad?.days ?? [] }) : null });
                }}
                className="settings-input h-7 rounded-md px-1.5 outline-none"
              >
                <option value={0}>Off</option>
                {[1, 2, 3].map((n) => (
                  <option key={n} value={n}>
                    {n}/day
                  </option>
                ))}
              </select>
              {cad && (
                <select value={dayKey} onChange={(e) => void save({ cadence: formatCadence(parseCadence(`${cad.perDay}/day ${e.target.value}`) ?? cad) })} className="settings-input h-7 rounded-md px-1.5 outline-none">
                  {DAY_OPTS.map(([v, l]) => (
                    <option key={v} value={v}>
                      {l}
                    </option>
                  ))}
                  {dayKey === 'custom' && <option value="custom">{formatCadence(cad).replace(/^\d+\/day /, '')}</option>}
                </select>
              )}
            </div>
          </Field>

          <Field label="Subtasks when scheduled">
            <input
              value={tpl}
              onChange={(e) => setTpl(e.target.value)}
              onBlur={() => tpl !== (view.meta.template?.join(', ') ?? '') && void save({ template: tpl.split(',').map((x) => x.trim()).filter(Boolean) })}
              placeholder="문제 풀기, velog 작성"
              className="settings-input h-7 w-full rounded-md px-2 outline-none"
            />
          </Field>

          <Field label="Source link">
            <input value={src} onChange={(e) => setSrc(e.target.value)} onBlur={() => src !== (view.meta.source ?? '') && void save({ source: src.trim() || null })} placeholder="https://" className="settings-input h-7 w-full rounded-md px-2 outline-none" />
          </Field>

        </Popover>
      )}
    </>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="mb-2.5">
      <div className="mb-1 text-[11px] text-faint">{label}</div>
      {children}
    </div>
  );
}

// ── Every Day · Inbox ──

/**
 * Every Day: Daily처럼 목록 + 시간표.
 * - 목록: 체크 = 오늘 완료(Daily ## 루틴), 끌어서 순서 바꾸기, 로드맵 할 일을 놓으면 루틴으로 복사
 * - 시간표: 루틴을 놓으면 시간이 정해지고, 블록을 끌어 옮기거나 길이를 바꾼다. 로드맵 할 일을 놓으면 그 시각의 루틴이 된다
 */
function EveryDayPanel() {
  const { routines, app } = useStore();
  const now = useNow();
  const today = todayStr();
  const over = useIsOver('everyday');
  const op = useStore((s) => s.op);
  const [text, setText] = useState('');
  // 목록·시간표는 오늘 완료 여부로 그린다 (루틴 파일의 체크박스는 늘 비어 있음)
  const items: Item[] = routines.map((r: RoutineView) => ({ ...r, done: r.doneToday, status: r.doneToday ? 'x' : ' ' }));
  const done = routines.filter((r) => r.doneToday).length;

  return (
    <aside className="min-w-0 space-y-4 lg:sticky lg:top-4">
      <div data-drop="everyday" className={`rounded-xl transition-shadow ${over ? 'ring-2 ring-accent/60' : ''}`}>
        <Card title={`Every Day${routines.length ? ` · ${done}/${routines.length}` : ''}`}>
          {items.length ? (
            <ItemTree items={items} statusOf={(i) => statusFor(i, today, now)} rowProps={{ actions: ['delete'], compact: true, reorder: true }} />
          ) : (
            <p className="px-1 py-1 text-[12px] leading-relaxed text-faint">매일 할 일을 적거나, 왼쪽 할 일을 여기로 끌어 놓아요.</p>
          )}
          <div className="mt-1.5 flex items-center gap-2 rounded-lg bg-surface-2 px-3 focus-within:bg-hover">
            <Icon name="plus" size={13} className="shrink-0 text-faint" />
            <input
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={async (e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing && text.trim()) {
                  if (await op('addEveryday', null, text.trim())) setText('');
                }
              }}
              placeholder="Add routine — 07:00 스쿼트 3×15"
              className="h-8 min-w-0 flex-1 bg-transparent text-[12.5px] outline-none placeholder:text-faint"
            />
          </div>
        </Card>
      </div>
      <Card title="Timeline" right={<span className="text-[11px] text-faint">끌어서 시간 정하기</span>}>
        <Timeline
          items={items}
          statusOf={(i) => statusFor(i, today, now)}
          now={now}
          date={EVERYDAY_DATE}
          isToday
          dayStart={app?.dayStart ?? '08:00'}
          dayEnd={app?.dayEnd ?? '19:00'}
          maxHeight={460}
        />
      </Card>
    </aside>
  );
}

function InboxCard({ items }: { items: Item[] }) {
  const open = items.filter((i) => i.kind !== 'note' && (!(i.kind === 'task' && i.done) || justCompleted(i.ref)));
  return (
    <section className="rounded-xl border border-line bg-surface">
      <header className="flex items-center gap-2 px-4 pt-3 pb-1">
        <h2 className="flex-1 text-[15px] font-semibold text-ink">Inbox</h2>
        {open.length > 0 && <span className="tabular text-[11.5px] text-faint">{open.length}</span>}
      </header>
      <div className="px-2.5 pb-2.5">
        {open.length > 0 && <ItemTree items={open} rowProps={{ actions: ['today', 'delete'], compact: true }} />}
        <QuickAdd defaultDate={null} className="mt-1 px-0.5" placeholder="Add to inbox" />
      </div>
    </section>
  );
}
