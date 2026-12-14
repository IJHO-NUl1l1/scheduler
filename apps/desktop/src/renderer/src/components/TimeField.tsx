import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

/**
 * 시간 고르기 (HH:MM, 24시간). 브라우저 기본 time 입력의 팝업은 꾸밀 수 없어서 직접 그린다.
 * 누르면 아래에 시·분 칸이 뜨고, 시를 누르면 시만 바뀌고, 분을 누르면 정해지고 닫힌다.
 * 맨 위 입력 칸에 직접 적을 수도 있다 (아무 분이나, 예: 7:37 · 0737). max24면 24:00까지 고를 수 있다 (하루 끝).
 * 팝업은 body에 띄운다 (설정·편집 패널의 스크롤 영역에 잘리지 않게). 모양은 styles.css "시간 고르기".
 */
export function TimeField({
  value,
  onChange,
  step = 5,
  onClear,
  placeholder = '--:--',
  label,
  max24 = false,
}: {
  value: string;
  onChange: (v: string) => void;
  /** 분 칸 간격 */
  step?: 5 | 10 | 15;
  /** 있으면 팝업 아래에 "지우기"가 생긴다 */
  onClear?: () => void;
  placeholder?: string;
  label?: string;
  /** 24:00(하루 끝)까지 허용 */
  max24?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const [h, m] = value ? value.split(':') : ['', ''];
  const [typed, setTyped] = useState('');
  const [bad, setBad] = useState(false);
  useEffect(() => {
    if (!open) return;
    setTyped(value);
    setBad(false);
  }, [open, value]);
  /** 적은 글 → HH:MM (못 읽으면 null) */
  const parseTyped = (t: string): string | null => {
    const x = /^(\d{1,2})(?::|\s*)(\d{2})$/.exec(t.trim()) ?? /^(\d{1,2})$/.exec(t.trim());
    if (!x) return null;
    const hh = Number(x[1]);
    const mm = Number(x[2] ?? 0);
    if (mm > 59 || hh > 24 || (hh === 24 && (!max24 || mm > 0))) return null;
    return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
  };
  const applyTyped = () => {
    const v = parseTyped(typed);
    if (!v) return setBad(true);
    pick(v.slice(0, 2), v.slice(3), true);
  };

  // 버튼 바로 아래, 화면 밖으로 나가면 위로
  useLayoutEffect(() => {
    if (!open || !btn.current) return;
    const r = btn.current.getBoundingClientRect();
    const ph = pop.current?.offsetHeight ?? 260;
    const pw = pop.current?.offsetWidth ?? 236;
    const below = r.bottom + 6 + ph <= window.innerHeight - 8;
    setPos({ left: Math.max(8, Math.min(r.left, window.innerWidth - pw - 8)), top: below ? r.bottom + 6 : r.top - 6 - ph });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (pop.current?.contains(t) || btn.current?.contains(t)) return;
      setOpen(false);
    };
    // Esc는 팝업만 닫는다 (설정 창·편집 패널까지 닫히지 않게)
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopImmediatePropagation();
      setOpen(false);
      btn.current?.focus();
    };
    document.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [open]);

  const pick = (hh: string, mm: string, close: boolean) => {
    const v = `${hh}:${mm}`;
    if (v !== value) onChange(v);
    if (close) {
      setOpen(false);
      btn.current?.focus();
    }
  };
  const hours = Array.from({ length: max24 ? 25 : 24 }, (_, i) => String(i).padStart(2, '0'));
  const minutes = Array.from({ length: 60 / step }, (_, i) => String(i * step).padStart(2, '0'));

  return (
    <>
      <button
        ref={btn}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={label}
        onClick={() => setOpen((o) => !o)}
        className="time-field tabular flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-[13px]"
        data-open={open ? '' : undefined}
      >
        <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" className="time-field-icon shrink-0" aria-hidden>
          <circle cx="8" cy="8" r="6.25" />
          <path d="M8 4.75V8l2.25 1.5" />
        </svg>
        <span className={value ? '' : 'text-faint'}>{value || placeholder}</span>
      </button>
      {open &&
        createPortal(
          <div
            ref={pop}
            role="dialog"
            aria-label={label ?? 'Pick a time'}
            className="time-pop pop-in fixed z-[90] w-[236px] rounded-xl p-2.5"
            style={{ left: pos?.left ?? -9999, top: pos?.top ?? -9999 }}
            onClick={(e) => e.stopPropagation()}
          >
            <input
              autoFocus
              value={typed}
              onChange={(e) => {
                setTyped(e.target.value);
                setBad(false);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  applyTyped();
                }
              }}
              placeholder={max24 ? '00:00 – 24:00' : '00:00 – 23:59'}
              aria-label="Type a time"
              className={`settings-input tabular mb-2 h-8 w-full rounded-md px-2 text-[13px] outline-none ${bad ? 'ring-1 ring-warn' : ''}`}
            />
            <div className="time-pop-label mb-1.5 px-0.5 text-[10.5px] tracking-[0.08em] uppercase">Hour</div>
            <div className="grid grid-cols-6 gap-1">
              {hours.map((x) => (
                <button key={x} type="button" className="time-cell tabular h-7 rounded-md text-[12.5px]" data-on={x === h ? '' : undefined} onClick={() => (x === '24' ? pick('24', '00', true) : pick(x, h === '24' ? '00' : m || '00', false))}>
                  {x}
                </button>
              ))}
            </div>
            <div className="time-pop-rule my-2 h-px" />
            <div className="time-pop-label mb-1.5 px-0.5 text-[10.5px] tracking-[0.08em] uppercase">Minute</div>
            <div className={`grid gap-1 ${minutes.length <= 4 ? 'grid-cols-4' : 'grid-cols-6'}`}>
              {minutes.map((x) => (
                <button key={x} type="button" className="time-cell tabular h-7 rounded-md text-[12.5px]" data-on={x === m ? '' : undefined} disabled={h === '24' && x !== '00'} onClick={() => pick(h || '09', x, true)}>
                  :{x}
                </button>
              ))}
            </div>
            {onClear && value && (
              <button
                type="button"
                className="time-clear mt-2 w-full rounded-md py-1 text-[11.5px]"
                onClick={() => {
                  onClear();
                  setOpen(false);
                }}
              >
                Clear
              </button>
            )}
          </div>,
          document.body,
        )}
    </>
  );
}
