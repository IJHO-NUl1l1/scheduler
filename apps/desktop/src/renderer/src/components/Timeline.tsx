import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { layoutTimeline, minutesOf, timeOfMinutes, type Item, type TimeStatus } from '@scheduler/core/pure';
import { useStore } from '../store';
import { useDrag } from '../drag';
import { useItemText } from './ItemRow';

const SNAP = 15;
const snap = (m: number) => Math.round(m / SNAP) * SNAP;

interface BlockDrag {
  ref: string;
  mode: 'move' | 'resize';
  startY: number;
  /** 누를 때 스크롤 위치 (끄는 중 자동 스크롤만큼 더한다) */
  scroll0: number;
  start: number;
  end: number;
  hasEnd: boolean;
  delta: number;
  moved: boolean;
  /** 커서 위치 (타임라인 밖에서 떠 있는 블록용) */
  x: number;
  y: number;
  /** 타임라인을 많이 벗어남: 놓으면 시간을 뺀다 */
  outside: boolean;
}

/** 저장이 끝나 새 시간이 들어올 때까지 놓은 자리를 유지한다 (놓는 순간 원래 자리로 튀지 않게) */
interface Pending {
  start: number;
  end: number;
  /** 시간 빼기: 새 목록이 올 때까지 숨김 */
  removed?: boolean;
}

/** 타임라인 둘레에서 이만큼 넘게 벗어나면 '시간 빼기' */
const OUTSIDE = 56;
/** 위·아래 끝 이 안쪽이면 자동 스크롤 */
const EDGE = 32;

/**
 * 타임라인. 시간이 있는 항목만 그린다.
 * - 블록을 누르고 끌면 블록이 떠올라 커서를 따라오고, 원래 자리엔 점선이 남는다 (15분 단위).
 *   타임라인 위·아래 끝에 가면 자동 스크롤, 타임라인 밖으로 많이 끌어내면 화면 위에 떠서 따라오고 놓으면 시간을 뺀다
 * - 놓으면 저장될 때까지 그 자리에 머문다. 위치·크기 변화는 부드럽게 옮겨 간다 (styles.css .tl-block)
 * - 블록 아래 끝을 끌면 길이 조절
 * - 목록의 항목을 끌어 오면 놓일 시각이 미리 보인다
 * - 블록 클릭: 편집
 */
export function Timeline({
  items,
  statusOf,
  now,
  date,
  isToday,
  dayStart,
  dayEnd,
  hourHeight = 52,
  full = false,
  maxHeight = 640,
  editable = true,
}: {
  items: Item[];
  statusOf: (i: Item) => TimeStatus | undefined;
  now: Date;
  date: string;
  isToday: boolean;
  dayStart: string;
  dayEnd: string;
  hourHeight?: number;
  full?: boolean;
  maxHeight?: number;
  editable?: boolean;
}) {
  const { op, edit, highlight, editing } = useStore();
  const itemText = useItemText();
  const [drag, setDrag] = useState<BlockDrag | null>(null);
  const [pending, setPending] = useState<Map<string, Pending>>(() => new Map());
  const putPending = (ref: string, p: Pending | null) =>
    setPending((m) => {
      const n = new Map(m);
      if (p) n.set(ref, p);
      else n.delete(ref);
      return n;
    });
  // 새 목록이 오면: 시간이 놓은 대로 바뀌었거나 항목이 없어졌으면(가상 → 실제 등) 유지를 끝낸다
  useEffect(() => {
    if (!pending.size) return;
    setPending((m) => {
      const n = new Map(m);
      for (const [ref, p] of m) {
        const it = items.find((i) => i.ref === ref);
        const t = it?.time;
        if (!it || (p.removed ? !t : t && minutesOf(t.start) === p.start && (t.end ? minutesOf(t.end) : p.end) === p.end)) n.delete(ref);
      }
      return n.size === m.size ? m : n;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items]);
  const incoming = useDrag((s) => (s.target?.kind === 'timeline' && s.target.date === date ? s.target.minute : undefined));
  const incomingItem = useDrag((s) => (s.target?.kind === 'timeline' && s.target.date === date ? s.item : null));
  const slots = layoutTimeline(items);
  const nowMin = now.getHours() * 60 + now.getMinutes();

  let from = full ? 0 : minutesOf(dayStart);
  let to = full ? 24 * 60 : minutesOf(dayEnd);
  for (const s of slots) {
    from = Math.min(from, s.start);
    to = Math.max(to, s.end);
  }
  if (isToday && !full) {
    from = Math.min(from, nowMin);
    to = Math.max(to, nowMin + 30);
  }
  from = Math.floor(from / 60) * 60;
  to = Math.min(24 * 60, Math.ceil(to / 60) * 60);
  const px = (min: number) => ((min - from) / 60) * hourHeight;
  const hours: number[] = [];
  for (let m = from; m <= to; m += 60) hours.push(m);

  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const target = isToday ? nowMin : (slots[0]?.start ?? minutesOf(dayStart));
    el.scrollTop = Math.max(0, px(target) - el.clientHeight / 3);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [from, isToday, date]);

  /** 저장 요청 + 끝날 때까지 놓은 자리 유지 (실패하거나 오래 걸리면 풀어 준다) */
  const save = (ref: string, p: Pending, run: () => Promise<unknown>) => {
    putPending(ref, p);
    const t = setTimeout(() => putPending(ref, null), 6000);
    void run().then((r) => {
      if (!r) {
        clearTimeout(t);
        putPending(ref, null);
      }
    });
  };

  const finish = (d: BlockDrag) => {
    if (!d.moved) {
      const item = items.find((i) => i.ref === d.ref);
      if (item) edit(item);
      return;
    }
    if (d.outside) {
      save(d.ref, { start: d.start, end: d.end, removed: true }, () => op('setTime', d.ref));
      return;
    }
    if (!d.delta) return;
    if (d.mode === 'move') {
      const s = Math.max(0, Math.min(24 * 60 - SNAP, d.start + d.delta));
      const e = d.hasEnd ? Math.min(24 * 60, s + (d.end - d.start)) : undefined;
      save(d.ref, { start: s, end: e ?? s + (d.end - d.start) }, () => op('setTime', d.ref, timeOfMinutes(s), e !== undefined ? timeOfMinutes(e) : undefined));
    } else {
      const e = Math.max(d.start + SNAP, Math.min(24 * 60, d.end + d.delta));
      save(d.ref, { start: d.start, end: e }, () => op('setTime', d.ref, timeOfMinutes(d.start), timeOfMinutes(e)));
    }
  };

  const incomingLen = incomingItem?.time?.end ? Math.max(SNAP, minutesOf(incomingItem.time.end) - minutesOf(incomingItem.time.start)) : 60;

  return (
    <div ref={scroller} className="relative overflow-y-auto pr-1" style={{ maxHeight }}>
      <div
        className="relative ml-12 select-none"
        style={{ height: px(to) + 12 }}
        data-drop={editable ? 'timeline' : undefined}
        data-date={date}
        data-from={from}
        data-hh={hourHeight}
      >
        {/* 시간 눈금 */}
        {hours.map((m) => (
          <div key={m} className="absolute right-0 left-0 border-t border-line" style={{ top: px(m) }}>
            <span className="tabular absolute -top-[7px] -left-12 w-9 text-right text-[10.5px] text-faint">{timeOfMinutes(m)}</span>
          </div>
        ))}
        {hours.slice(0, -1).map((m) => (
          <div key={`h${m}`} className="absolute right-0 left-0 border-t border-dotted border-line/50" style={{ top: px(m + 30) }} />
        ))}

        {slots.map((s) => {
          const st = statusOf(s.item);
          const done = st === 'done' || st === 'ended';
          const isEvent = s.item.kind === 'event';
          const d = drag?.ref === s.item.ref ? drag : null;
          const p = pending.get(s.item.ref);
          if (p?.removed) return null;
          const lifted = !!d?.moved && !d.outside;
          const away = !!d?.moved && d.outside;
          const s0 = p?.start ?? s.start;
          const e0 = p?.end ?? s.end;
          const start = d && d.mode === 'move' && !away ? s0 + d.delta : s0;
          const end = d && !away ? (d.mode === 'move' ? e0 + d.delta : Math.max(s0 + SNAP, e0 + d.delta)) : e0;
          const width = 100 / s.columns;
          const left = `calc(${s.column * width}% + 3px)`;
          const w = `calc(${width}% - 6px)`;
          const height = Math.max(24, px(end) - px(start) - 3);
          const tall = height >= 40;
          const tone =
            st === 'ongoing'
              ? 'bg-accent text-on-accent before:bg-on-accent/40'
              : st === 'overdue'
                ? 'bg-warn-soft text-ink before:bg-warn'
                : isEvent
                  ? 'bg-event-soft text-ink before:bg-event'
                  : 'bg-accent-soft text-ink before:bg-accent';
          return (
            <div key={s.item.ref}>
              {/* 들어 올렸을 때 원래 자리 */}
              {(lifted || away) && (
                <div className="absolute rounded-lg border border-dashed border-faint/60" style={{ top: px(s.start) + 1.5, height: Math.max(24, px(s.end) - px(s.start) - 3), left, width: w }} />
              )}
              <div
                title={`${s.item.time?.start}${s.item.time?.end ? `–${s.item.time.end}` : ''} ${itemText(s.item.text)}`}
                onPointerDown={(e) => {
                  if (!editable || e.button !== 0) return;
                  e.preventDefault();
                  const rect = e.currentTarget.getBoundingClientRect();
                  const mode = e.clientY > rect.bottom - 8 ? 'resize' : 'move';
                  const sc = scroller.current;
                  let cur: BlockDrag = { ref: s.item.ref, mode, startY: e.clientY, scroll0: sc?.scrollTop ?? 0, start: s0, end: e0, hasEnd: !!s.item.time?.end, delta: 0, moved: false, x: e.clientX, y: e.clientY, outside: false };
                  setDrag(cur);
                  // 창 전체에서 받아서 앱 어디로 끌어도 따라온다
                  const update = (x: number, y: number) => {
                    const box = sc?.getBoundingClientRect();
                    const dy = y - cur.startY + ((sc?.scrollTop ?? 0) - cur.scroll0);
                    const far = box ? Math.max(box.left - x, x - box.right, box.top - y, y - box.bottom) : 0;
                    cur = {
                      ...cur,
                      x,
                      y,
                      delta: snap((dy / hourHeight) * 60),
                      moved: cur.moved || Math.abs(y - cur.startY) > 4 || Math.abs(x - e.clientX) > 4,
                      outside: cur.mode === 'move' && far > OUTSIDE,
                    };
                    setDrag(cur);
                  };
                  // 위·아래 끝에 머무는 동안 계속 스크롤
                  const auto = setInterval(() => {
                    if (!sc || cur.outside) return;
                    const box = sc.getBoundingClientRect();
                    if (cur.x < box.left || cur.x > box.right) return;
                    const step = cur.y < box.top + EDGE ? -10 : cur.y > box.bottom - EDGE ? 10 : 0;
                    if (!step) return;
                    const before = sc.scrollTop;
                    sc.scrollTop = before + step;
                    if (sc.scrollTop !== before) update(cur.x, cur.y);
                  }, 16);
                  const move = (ev: PointerEvent) => update(ev.clientX, ev.clientY);
                  const up = () => {
                    clearInterval(auto);
                    window.removeEventListener('pointermove', move);
                    window.removeEventListener('pointerup', up);
                    document.body.style.cursor = '';
                    finish(cur);
                    setDrag(null);
                  };
                  document.body.style.cursor = mode === 'resize' ? 'ns-resize' : 'grabbing';
                  window.addEventListener('pointermove', move);
                  window.addEventListener('pointerup', up);
                }}
                data-dragging={d?.moved ? '' : undefined}
                className={`tl-block group absolute overflow-hidden rounded-lg py-1 pr-2 pl-3 text-[12px] leading-tight before:absolute before:top-1 before:bottom-1 before:left-1 before:w-[3px] before:rounded-full ${tone} ${
                  done && !lifted ? 'opacity-45' : ''
                } ${highlight.has(s.item.ref) || editing?.ref === s.item.ref ? 'ring-1 ring-accent' : ''} ${
                  lifted ? 'z-30 scale-[1.03] -rotate-[0.6deg] opacity-95 shadow-[0_20px_44px_-10px_rgba(0,0,0,0.8)]' : away ? 'opacity-25' : ''
                } ${editable ? (lifted ? 'cursor-grabbing' : 'cursor-grab') : ''}`}
                style={{ top: px(start) + 1.5, height, left, width: w }}
              >
                {tall ? (
                  <>
                    <div className={`truncate font-semibold ${done ? 'line-through' : ''}`}>{itemText(s.item.text)}</div>
                    <div className="tabular mt-0.5 truncate text-[11px] opacity-70">
                      {timeOfMinutes(start)}
                      {s.item.time?.end || d?.mode === 'resize' ? ` – ${timeOfMinutes(end)}` : ''}
                    </div>
                  </>
                ) : (
                  <div className="flex items-baseline gap-1.5 truncate">
                    <span className={`truncate font-semibold ${done ? 'line-through' : ''}`}>{itemText(s.item.text)}</span>
                    <span className="tabular shrink-0 text-[10.5px] opacity-70">{timeOfMinutes(start)}</span>
                  </div>
                )}
                {editable && <div className="absolute right-2 bottom-0.5 left-2 h-1.5 cursor-ns-resize rounded-full opacity-0 group-hover:bg-current/20 group-hover:opacity-100" />}
              </div>
              {/* 옮길 시각 */}
              {lifted && (
                <div className="tabular pointer-events-none absolute z-40 rounded-md bg-ink px-1.5 py-0.5 text-[11px] font-semibold text-bg shadow-lg" style={{ top: px(start) - 9, right: 6 }}>
                  {timeOfMinutes(start)}–{timeOfMinutes(end)}
                </div>
              )}
            </div>
          );
        })}

        {/* 타임라인 밖으로 끌어낸 블록: 화면 위에 떠서 커서를 따라온다. 놓으면 시간 빼기 */}
        {drag?.moved &&
          drag.outside &&
          (() => {
            const it = items.find((i) => i.ref === drag.ref);
            return it
              ? createPortal(
                  <div className="pointer-events-none fixed inset-0 z-[100]">
                    <div
                      className="absolute flex max-w-[260px] items-center gap-2 rounded-xl border border-line bg-surface-2/95 px-3 py-2 text-[13px] shadow-[0_24px_60px_-12px_rgba(0,0,0,0.75)] backdrop-blur-sm"
                      style={{ left: drag.x - 24, top: drag.y - 16, transform: 'rotate(-1.2deg) scale(1.03)' }}
                    >
                      <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-accent" />
                      <span className="truncate">{itemText(it.text)}</span>
                    </div>
                    <div className="absolute rounded-md bg-warn px-2 py-0.5 text-[11.5px] font-semibold text-white shadow-lg" style={{ left: drag.x + 14, top: drag.y + 22 }}>
                      Remove time
                    </div>
                  </div>,
                  document.body,
                )
              : null;
          })()}

        {/* 목록에서 끌어 온 항목이 놓일 자리 */}
        {incoming !== undefined && (
          <div className="pointer-events-none absolute right-1 left-1 z-20 rounded-lg border-2 border-dashed border-accent bg-accent-soft" style={{ top: px(incoming), height: Math.max(20, px(incoming + incomingLen) - px(incoming)) }}>
            <span className="tabular px-2 text-[11px] font-semibold text-accent">
              {timeOfMinutes(incoming)}–{timeOfMinutes(Math.min(24 * 60, incoming + incomingLen))}
            </span>
          </div>
        )}

        {isToday && nowMin >= from && nowMin <= to && (
          <div className="pointer-events-none absolute right-0 left-0 z-10" style={{ top: px(nowMin) }}>
            {/* 현재 시각 선. 모양은 테마가 바꾼다 (styles.css .now-line / .now-pill) */}
            <div className="now-line relative h-[1.5px] bg-now" data-half={nowMin < 12 * 60 ? 'am' : 'pm'}>
              <span aria-hidden className="now-lights" />
              <span className="now-pill tabular absolute -top-[9px] -left-12 w-[42px] rounded bg-now px-1 text-center text-[10px] font-semibold text-white">{timeOfMinutes(nowMin)}</span>
            </div>
          </div>
        )}
      </div>
      {slots.length === 0 && editable && <p className="mt-2 text-center text-[12px] text-faint">목록의 항목을 여기로 끌어 놓으면 시간이 정해져요</p>}
    </div>
  );
}
