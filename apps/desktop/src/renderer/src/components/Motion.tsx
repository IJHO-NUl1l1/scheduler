import { useEffect, useRef, useState } from 'react';

/**
 * 숫자·게이지가 바뀔 때 한 번에 튀지 않고 자연스럽게 움직이게 하는 공용 도구.
 * - RollNumber: 자리마다 0~9 띠가 굴러가는 다이얼(오도미터). 중간 숫자를 거쳐 올라가고 내려간다
 * - useTween: 값이 바뀌면 rAF로 부드럽게 따라가는 값 (칸 게이지처럼 CSS 전환이 안 되는 곳)
 * - useMounted: 처음 그릴 때 게이지가 0에서 차오르게 (한 프레임 뒤 true)
 * 움직임 줄이기 설정이면 바로 바뀐다.
 */

const reduced = () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);

/** target으로 부드럽게 따라가는 값. fromZero면 처음에도 0에서 출발 */
export function useTween(target: number, ms = 700, fromZero = false): number {
  const [v, setV] = useState(fromZero && !reduced() ? 0 : target);
  const cur = useRef(v);
  useEffect(() => {
    if (reduced() || cur.current === target) {
      cur.current = target;
      setV(target);
      return;
    }
    const from = cur.current;
    // 시작 시각은 첫 프레임 시각으로 잡는다. rAF 시각은 그 프레임의 시작이라 effect 시각보다 이를 수 있고,
    // 그러면 k가 음수가 되어 첫 프레임이 반대로 튄다
    let t0 = -1;
    let raf = 0;
    const step = (now: number) => {
      if (t0 < 0) t0 = now;
      const k = Math.max(0, Math.min(1, (now - t0) / ms));
      const x = from + (target - from) * easeOut(k);
      cur.current = x;
      setV(x);
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target, ms]);
  return v;
}

/** 처음 그린 다음 프레임에 true: CSS 전환으로 0 → 값 차오르기에 쓴다 */
export function useMounted(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const id = requestAnimationFrame(() => requestAnimationFrame(() => setOn(true)));
    return () => cancelAnimationFrame(id);
  }, []);
  return on;
}

const DIGITS = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];

/**
 * 다이얼처럼 굴러가는 숫자. 글자 기준선과 폭은 그대로 두고(보이지 않는 숫자가 자리를 잡음)
 * 그 위에 0~9 띠를 겹쳐 clip-path로 한 칸만 보이게 한다.
 * 자리는 오른쪽부터 key를 줘서 자릿수가 늘어도 일의 자리는 이어서 굴러간다.
 */
export function RollNumber({ value, className = '' }: { value: number; className?: string }) {
  const s = String(Math.round(value));
  const chars = s.split('');
  return (
    <span className={`roll-num inline-flex ${className}`} aria-label={s}>
      {chars.map((c, i) => {
        const key = chars.length - i;
        if (!/\d/.test(c)) {
          return (
            <span key={`c${key}`} aria-hidden>
              {c}
            </span>
          );
        }
        const d = Number(c);
        return (
          <span key={key} aria-hidden className="roll-digit relative inline-block">
            <span className="invisible">{c}</span>
            <span className="roll-strip absolute top-0 left-0 flex w-full flex-col items-center" style={{ transform: `translateY(${-d * 10}%)` }}>
              {DIGITS.map((n) => (
                <span key={n}>{n}</span>
              ))}
            </span>
          </span>
        );
      })}
    </span>
  );
}
