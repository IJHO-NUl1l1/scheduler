import { useEffect, useRef, useState, type ReactNode } from 'react';
import { normalizeMemo } from '@scheduler/core/pure';
import { useStore } from '../store';
import { addDaysStr, fmtShortDate, todayStr } from '../lib';
import { Icon, IconButton, Segmented } from './ui';
import { TimeField } from './TimeField';

/**
 * 항목 편집 패널 (오른쪽). 바꾸는 즉시 파일에 반영되고 하단에 되돌리기가 뜬다.
 */
export function Editor() {
  const { editing: item, edit, op } = useStore();
  const [text, setText] = useState('');
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [sub, setSub] = useState('');
  // 하위 할 일 입력 칸은 + Add subtask를 눌러야 열린다
  const [subOpen, setSubOpen] = useState(false);
  const [memo, setMemo] = useState('');

  useEffect(() => {
    setText(item?.text ?? '');
    setStart(item?.time?.start ?? '');
    setEnd(item?.time?.end ?? '');
    setMemo(item?.memo ?? '');
  }, [item?.ref, item?.text, item?.time?.start, item?.time?.end, item?.memo]);
  useEffect(() => {
    setSubOpen(false);
    setSub('');
  }, [item?.ref]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      flush.current();
      edit(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [edit]);

  // 메인 화면(사이드바·페이지)을 누르면 닫는다. Claude 대화창·알림·확인 창은 표시가 없어 그대로 둔다.
  // 닫기 전에 입력 중인 글·시간을 직접 저장한다 (패널이 바로 사라지면 onBlur 저장이 안 올 수 있다)
  const panel = useRef<HTMLElement>(null);
  const flush = useRef<() => void>(() => {});
  // 같은 값을 두 번 보내지 않게 (직접 저장 뒤 blur가 또 오는 경우). 항목이 바뀌면 비운다
  const sent = useRef<{ ref?: string; text?: string; time?: string; memo?: string }>({});
  if (sent.current.ref !== item?.ref) sent.current = { ref: item?.ref };
  const open = !!item;
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Element | null;
      if (!t || panel.current?.contains(t) || !t.closest('[data-dismiss-editor]')) return;
      flush.current();
      edit(null);
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [open, edit]);

  // 훅은 모두 아래 return보다 위에서 부른다 (항목이 생길 때 훅 개수가 달라지면 화면 전체가 깨진다)
  const routineIds = useStore((s) => s.routines);

  if (!item) return null;
  const today = todayStr();
  const isGoal = item.section === '목표' && /^(Monthly|Yearly)\//.test(item.file);
  // 로드맵 항목: 날짜를 정하면 그날로 꺼낸다(원본은 남음). 루틴: 날짜 없음
  const roadmapItem = item.file.startsWith('Roadmap/') && item.file !== 'Roadmap/_everyday.md';
  const routine = item.file === 'Roadmap/_everyday.md';
  // 그날 루틴 항목(가상 포함): 날짜에 붙어 있어서 옮길 수 없다
  const routineInstance = !!item.origin && routineIds.some((r) => r.id === item.origin);
  const where = roadmapItem ? (item.scheduled ?? null) : (item.fileDate ?? null);
  const ref = item.ref;

  const saveText = () => {
    const t = text.trim();
    if (!t || t === item.text || t === sent.current.text) return;
    sent.current.text = t;
    void op('update', ref, { text: t });
  };
  const saveTime = (s: string, e: string) => {
    if (!s) {
      if (item.time) void op('setTime', ref);
      return;
    }
    if (e && e <= s) return;
    if (s === item.time?.start && (e || undefined) === item.time?.end) return;
    if (sent.current.time === `${s}-${e}`) return;
    sent.current.time = `${s}-${e}`;
    void op('setTime', ref, s, e || undefined);
  };
  const saveMemo = () => {
    const m = normalizeMemo(memo);
    if (m === (item.memo ?? null) || sent.current.memo === (m ?? '')) return;
    sent.current.memo = m ?? '';
    void op('setMemo', ref, m);
  };
  /** 시간 없는 항목을 일정으로: 오늘이면 다음 정시, 아니면 09:00부터 1시간 */
  const eventTime = () => {
    const now = new Date();
    const h = item.fileDate && item.fileDate !== today ? 9 : Math.min(now.getHours() + 1, 23);
    const hh = (n: number) => `${String(n).padStart(2, '0')}:00`;
    return h < 23 ? { start: hh(h), end: hh(h + 1) } : { start: hh(h) };
  };
  flush.current = () => {
    saveText();
    saveMemo();
    if (start !== (item.time?.start ?? '') || end !== (item.time?.end ?? '')) saveTime(start, end);
  };

  return (
    <aside ref={panel} className="absolute top-0 right-0 bottom-0 z-40 flex w-[360px] flex-col border-l border-line bg-surface shadow-2xl shadow-black/50">
      <header className="flex items-center gap-2 border-b border-line px-4 py-3">
        <span className="text-[13px] font-semibold">{isGoal ? 'Edit goal' : 'Edit item'}</span>
        <span className="text-[11px] text-faint">{where ? fmtShortDate(where, today) : item.file.replace(/\.md$/, '')}</span>
        <IconButton icon="close" title="Close (Esc)" onClick={() => edit(null)} className="ml-auto" />
      </header>

      <div className="editor-scroll flex-1 space-y-5 overflow-y-auto py-4 pr-2.5 pl-4">
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          onBlur={saveText}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault();
              (e.target as HTMLTextAreaElement).blur();
            }
          }}
          rows={2}
          className="w-full resize-none rounded-lg bg-surface-2 px-3 py-2 text-[15px] font-medium outline-none focus:bg-hover"
        />

        {!isGoal && (
          <Field label="Type">
            <Segmented
              value={item.kind === 'note' ? 'task' : item.kind}
              options={[
                ['task', 'Task'],
                ['event', 'Event'],
                ['allday', 'All day'],
              ]}
              onChange={(k) => k !== item.kind && void op('setKind', ref, k, k === 'event' && !item.time ? eventTime() : undefined)}
            />
            <p className="mt-1 text-[11px] text-faint">일정은 체크 없이 시간이 지나면 끝나요 (회의 등)</p>
          </Field>
        )}

        {item.kind === 'task' && (
          <Field label="Status">
            <div className="flex items-center gap-2">
              <Segmented
                value={item.done ? 'done' : 'todo'}
                options={[
                  ['todo', 'To do'],
                  ['done', 'Done'],
                ]}
                onChange={(v) => (v === 'done') !== item.done && void op('complete', ref, v === 'done')}
              />
              {item.done && item.doneDate && <span className="text-[11px] text-faint">{fmtShortDate(item.doneDate, today)}</span>}
            </div>
          </Field>
        )}

        {!isGoal && !routine && !routineInstance && (
          <Field label={roadmapItem ? 'Schedule' : 'Date'}>
            {/* 한 줄 고정: 스크롤바가 생겨도 Inbox가 아래로 내려가지 않게 날짜 칸이 줄어든다 */}
            <div className="flex items-center gap-1.5">
              <input
                type="date"
                value={where ?? ''}
                onChange={(e) => e.target.value && e.target.value !== where && void op('move', ref, e.target.value)}
                className="min-w-0 flex-1 rounded-lg bg-surface-2 px-2.5 py-1.5 text-[13px] outline-none"
              />
              <Pill active={where === today} onClick={() => void op('move', ref, today)}>Today</Pill>
              <Pill active={where === addDaysStr(today, 1)} onClick={() => void op('move', ref, addDaysStr(today, 1))}>Tomorrow</Pill>
              {!roadmapItem && <Pill active={where === null && item.file === 'Inbox.md'} onClick={() => void op('move', ref, null)}>Inbox</Pill>}
            </div>
          </Field>
        )}

        {!isGoal && !roadmapItem && item.kind !== 'allday' && (
          <Field label="Time">
            <div className="flex items-center gap-1.5">
              <TimeField
                label="Start"
                step={15}
                value={start}
                onChange={(v) => {
                  setStart(v);
                  saveTime(v, end);
                }}
              />
              <span className="text-faint">–</span>
              <TimeField
                label="End"
                step={15}
                value={end}
                placeholder="End"
                onChange={(v) => {
                  setEnd(v);
                  saveTime(start, v);
                }}
                onClear={() => {
                  setEnd('');
                  saveTime(start, '');
                }}
              />
              {item.time && <Pill onClick={() => void op('setTime', ref)}>Clear time</Pill>}
            </div>
            {end && start && end <= start && <p className="mt-1 text-[11px] text-warn">끝 시간이 시작보다 빨라요</p>}
          </Field>
        )}

        {item.kind === 'task' && (
          <Field label="Due">
            <div className="flex items-center gap-1.5">
              <input
                type="date"
                value={item.due ?? ''}
                onChange={(e) => void op('update', ref, { due: e.target.value || null })}
                className="rounded-lg bg-surface-2 px-2.5 py-1.5 text-[13px] outline-none"
              />
              {item.due && <Pill onClick={() => void op('update', ref, { due: null })}>Clear</Pill>}
            </div>
          </Field>
        )}

        {item.kind === 'task' && !isGoal && (
          <div>
            {subOpen ? (
              <input
                autoFocus
                value={sub}
                onChange={(e) => setSub(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.stopPropagation();
                    setSubOpen(false);
                    setSub('');
                  }
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing && sub.trim()) {
                    void op('addTask', { text: sub.trim(), parentRef: ref });
                    setSub('');
                  }
                }}
                onBlur={() => !sub.trim() && setSubOpen(false)}
                placeholder="Subtask · Enter to add"
                className="w-full rounded-lg bg-surface-2 px-3 py-1.5 text-[13px] outline-none placeholder:text-faint focus:bg-hover"
              />
            ) : (
              <button type="button" onClick={() => setSubOpen(true)} className="-ml-1 flex items-center gap-1.5 rounded-md px-1 py-1 text-[12.5px] text-muted hover:text-ink">
                <Icon name="plus" size={14} /> Add subtask
              </button>
            )}
          </div>
        )}

        <Field label="Memo">
          <textarea
            value={memo}
            onChange={(e) => setMemo(e.target.value)}
            onBlur={saveMemo}
            rows={4}
            placeholder="Notes, links…"
            className="w-full resize-y rounded-lg bg-surface-2 px-3 py-2 text-[13px] leading-relaxed outline-none placeholder:text-faint focus:bg-hover"
          />
        </Field>
      </div>

      <footer className="flex items-center gap-2 border-t border-line px-4 py-3">
        <button
          type="button"
          onClick={() => void op('remove', ref)}
          className="flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12px] text-warn hover:bg-warn-soft"
        >
          <Icon name="trash" size={14} /> Delete
        </button>
        <span className="ml-auto text-[11px] text-faint">바꾸면 바로 저장 · 되돌리기 가능</span>
      </footer>
    </aside>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <div className="mb-1.5 text-[11px] font-medium text-muted">{label}</div>
      {children}
    </div>
  );
}

function Pill({ children, onClick, active }: { children: ReactNode; onClick: () => void; active?: boolean }) {
  return (
    <button type="button" onClick={onClick} className={`shrink-0 rounded-lg px-2.5 py-1.5 text-[12px] whitespace-nowrap ${active ? 'bg-accent-soft text-accent' : 'bg-surface-2 text-muted hover:bg-hover hover:text-ink'}`}>
      {children}
    </button>
  );
}
