import { useTheme } from '../themes';
import { useId, type ReactNode, type SVGProps } from 'react';
import { useMounted } from './Motion';

const ICONS = {
  // 대시보드: 크기가 다른 네 칸 (위젯 격자)
  dashboard:
    'M5.5 4h3.5A1.5 1.5 0 0 1 10.5 5.5v5A1.5 1.5 0 0 1 9 12H5.5A1.5 1.5 0 0 1 4 10.5v-5A1.5 1.5 0 0 1 5.5 4zM15 4h3.5A1.5 1.5 0 0 1 20 5.5v1.5A1.5 1.5 0 0 1 18.5 8.5H15A1.5 1.5 0 0 1 13.5 7V5.5A1.5 1.5 0 0 1 15 4zM15 11.5h3.5A1.5 1.5 0 0 1 20 13v5.5A1.5 1.5 0 0 1 18.5 20H15a1.5 1.5 0 0 1-1.5-1.5V13a1.5 1.5 0 0 1 1.5-1.5zM5.5 15h3.5a1.5 1.5 0 0 1 1.5 1.5v2A1.5 1.5 0 0 1 9 20H5.5A1.5 1.5 0 0 1 4 18.5v-2A1.5 1.5 0 0 1 5.5 15z',
  // Daily: 체크리스트 (그날 할 일)
  day: 'M10 6.5h10M10 12h10M10 17.5h10M4 6.5l1.3 1.3L7.8 5.3M4 12l1.3 1.3 2.5-2.5M4.6 17.5h2.6',
  // Calendar: 날짜 점이 찍힌 달력
  calendar: 'M6 5h12a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM4 10h16M8.5 3v4M15.5 3v4M8 14h.01M12 14h.01M16 14h.01M8 17h.01M12 17h.01',
  // Goals: 깃발
  goals: 'M6 21V4.5M6 4.5c3-1.6 5.5 1.6 8.5 0s4.5-.8 4.5-.8v8.6s-1.5-.8-4.5.8-5.5-1.6-8.5 0',
  // Backlog: 쌓인 층 (날짜 없는 할 일 더미)
  inbox: 'M12 4 3.5 8.2 12 12.4l8.5-4.2zM3.5 12.2 12 16.4l8.5-4.2M3.5 16.2 12 20.4l8.5-4.2',
  chat: 'M6 5h12a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-7l-4.5 3.5V16H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z',
  left: 'M15 6l-6 6 6 6',
  right: 'M9 6l6 6-6 6',
  plus: 'M12 5v14M5 12h14',
  close: 'M6 6l12 12M18 6 6 18',
  trash: 'M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13',
  folder: 'M3 6h6l2 2h10v11H3z',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  arrow: 'M5 12h14M13 6l6 6-6 6',
  // 채팅: 보내기(위 화살표), 새 대화(연필), 멈춤
  send: 'M12 19V5M6 11l6-6 6 6',
  compose: 'M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4',
  stop: 'M8 8h8v8H8z',
  settings: 'M4 7h10M18 7h2M4 17h4M12 17h8M14 5v4M8 15v4',
  // 동기화: 도는 화살표 둘
  sync: 'M4.5 10.5a7.8 7.8 0 0 1 14-2.5M19 4v4.2h-4.2M19.5 13.5a7.8 7.8 0 0 1-14 2.5M5 20v-4.2h4.2',
  // 사이드바 펼치기/접기: 왼쪽 칸이 나뉜 창
  sidebar: 'M5.5 4h13A1.5 1.5 0 0 1 20 5.5v13a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18.5v-13A1.5 1.5 0 0 1 5.5 4zM9.5 4v16',
} as const;

export type IconName = keyof typeof ICONS;

export function Icon({ name, size = 16, ...rest }: { name: IconName; size?: number } & SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" {...rest}>
      <path d={ICONS[name]} />
    </svg>
  );
}

/** 화면 상자. 테마 장식(대시보드 위젯과 같은 테두리 빛·모서리 전구 줄)이 붙는다 */
export function Card({ title, right, children, className = '', pad = true }: { title?: ReactNode; right?: ReactNode; children: ReactNode; className?: string; pad?: boolean }) {
  const Decor = useTheme().CardDecor;
  const id = useId();
  return (
    <section className={`widget-frame relative overflow-hidden rounded-xl border border-line/60 bg-surface ${className}`}>
      {Decor && <Decor id={typeof title === 'string' ? title : id} />}
      {(title || right) && (
        <header className="flex items-center justify-between gap-2 px-4 pt-3.5 pb-2">
          {title && <h2 className="text-[13px] font-semibold tracking-tight text-ink">{title}</h2>}
          {right}
        </header>
      )}
      <div className={pad ? 'px-4 pb-3.5' : ''}>{children}</div>
    </section>
  );
}

export function Progress({ value, className = '', tone = 'accent' }: { value: number; className?: string; tone?: 'accent' | 'ok' }) {
  const pct = Math.max(0, Math.min(1, value)) * 100;
  const on = useMounted();
  return (
    <div className={`h-1.5 overflow-hidden rounded-full bg-surface-2 ${className}`}>
      <div className={`progress-fill h-full rounded-full ${tone === 'ok' ? 'bg-ok' : 'bg-accent'}`} style={{ width: `${on ? pct : 0}%` }} />
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  const art = useTheme().emptyArt;
  return (
    <p className="py-3 text-[13px] text-faint">
      {art}
      {children}
    </p>
  );
}

export function Segmented<T extends string>({ value, options, onChange }: { value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <div className="inline-flex rounded-lg bg-surface-2 p-0.5 text-[12px]">
      {options.map(([v, label]) => (
        <button
          key={v}
          type="button"
          onClick={() => onChange(v)}
          className={`rounded-md px-3 py-1 transition-colors ${value === v ? 'bg-hover font-medium text-ink' : 'text-muted hover:text-ink'}`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

export function IconButton({ icon, title, onClick, className = '' }: { icon: IconName; title: string; onClick: () => void; className?: string }) {
  return (
    <button type="button" title={title} aria-label={title} onClick={onClick} className={`rounded-md p-1.5 text-muted hover:bg-hover hover:text-ink ${className}`}>
      <Icon name={icon} size={15} />
    </button>
  );
}

/** ◀ 제목 ▶ [오늘] */
export function Pager({ label, onPrev, onNext, onToday, todayLabel = 'Today' }: { label: ReactNode; onPrev: () => void; onNext: () => void; onToday?: () => void; todayLabel?: string }) {
  return (
    <div className="flex items-center gap-1">
      <IconButton icon="left" title="Previous" onClick={onPrev} />
      <div className="min-w-[150px] text-center text-[15px] font-semibold tracking-tight">{label}</div>
      <IconButton icon="right" title="Next" onClick={onNext} />
      {onToday && (
        <button type="button" onClick={onToday} className="ml-1 rounded-md px-2.5 py-1 text-[12px] text-muted hover:bg-hover hover:text-ink">
          {todayLabel}
        </button>
      )}
    </div>
  );
}

export function SectionTitle({ children, right }: { children: ReactNode; right?: ReactNode }) {
  return (
    <div className="mb-1.5 flex items-center justify-between px-1">
      <h3 className="text-[11px] font-semibold tracking-wider text-faint">{children}</h3>
      {right}
    </div>
  );
}
