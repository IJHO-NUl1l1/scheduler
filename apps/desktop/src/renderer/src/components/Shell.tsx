import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Clock } from './Clock';
import { WeatherBlock } from './WeatherView';
import { useTheme } from '../themes';
import { FONTS } from '@shared/themes';
import type { SyncStatus } from '@shared/api';
import { useStore, type Tab } from '../store';
import { WEEK, dayInfo, parseD, todayStr, useNow, MONTH, MONTH_LONG, WEEK_LONG } from '../lib';
import { Icon, type IconName } from './ui';
import { QuickAdd } from './QuickAdd';
import { TimeField } from './TimeField';
import { RollNumber } from './Motion';

const NAV: { tab: Tab; label: string; icon: IconName }[] = [
  { tab: 'dashboard', label: 'Dashboard', icon: 'dashboard' },
  { tab: 'day', label: 'Daily', icon: 'day' },
  { tab: 'calendar', label: 'Calendar', icon: 'calendar' },
  { tab: 'goals', label: 'Goals', icon: 'goals' },
  { tab: 'roadmap', label: 'Roadmap', icon: 'inbox' },
];

/**
 * 하루 호: 근무 시작~끝을 곡선으로 그리고 지금 위치에 해를 놓는다 (시간에 따른 변화 요소).
 */
function DayArc({ now, start, end }: { now: Date; start: string; end: string }) {
  const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  const s = toMin(start);
  const e = toMin(end);
  const m = now.getHours() * 60 + now.getMinutes();
  const t = Math.max(0, Math.min(1, (m - s) / Math.max(1, e - s)));
  const outside = m < s || m > e;
  // 2차 베지어 곡선 위의 점
  const P0 = [6, 46];
  const P1 = [88, -8];
  const P2 = [170, 46];
  const pt = (k: number, i: 0 | 1) => (1 - k) ** 2 * P0[i]! + 2 * (1 - k) * k * P1[i]! + k ** 2 * P2[i]!;
  const d = `M ${P0[0]} ${P0[1]} Q ${P1[0]} ${P1[1]} ${P2[0]} ${P2[1]}`;
  const left = Math.max(0, e - m);
  return (
    <div className="mt-3.5">
      <svg viewBox="0 0 176 52" className="w-full overflow-visible">
        <line x1="0" y1="46.5" x2="176" y2="46.5" stroke="var(--line)" strokeWidth="1" />
        <path d={d} fill="none" stroke="var(--line)" strokeWidth="1.25" strokeDasharray="2 3" />
        <path d={d} fill="none" stroke="var(--accent)" strokeWidth="1.5" pathLength={1} strokeDasharray={`${t} 1`} opacity={outside ? 0.35 : 0.9} />
        <circle cx={pt(t, 0)} cy={pt(t, 1)} r="7" fill="var(--accent)" opacity={outside ? 0.08 : 0.15} />
        <circle cx={pt(t, 0)} cy={pt(t, 1)} r="3.25" fill={outside ? 'var(--faint)' : 'var(--accent)'} />
      </svg>
      <div className="tabular mt-1 flex justify-between text-[10px] text-faint">
        <span>{start}</span>
        <span>{outside ? (m < s ? 'Not started' : 'Day done') : `${Math.floor(left / 60)}h ${left % 60}m left`}</span>
        <span>{end}</span>
      </div>
    </div>
  );
}

export function Sidebar() {
  const { tab, go, home, app, chatOpen, setChatOpen, prefs, setPrefs, weather, weatherError, loadWeather, setSettingsOpen } = useStore();
  const now = useNow();
  const open = home?.today.items.filter((x) => x.item.kind === 'task' && !x.item.done).length ?? 0;
  const counts: Partial<Record<Tab, number>> = { day: open, roadmap: home?.inbox.length ?? 0 };
  const p = home?.progress;
  const clockStyle = prefs?.clockStyle ?? 'digital';
  const { SidebarOrnament: Ornament, SidebarFeature: Feature } = useTheme();

  const shown = useStore((s) => s.sidebarOpen);
  return (
    // 접기/펼치기: 바깥 틀의 폭만 220 ↔ 0으로 부드럽게 바꾸고 안쪽은 폭을 유지 (내용이 찌그러지지 않게)
    <div data-dismiss-editor className={`sidebar-wrap shrink-0 overflow-hidden ${shown ? 'w-[220px]' : 'w-0'}`} aria-hidden={!shown} inert={!shown}>
    <nav className="relative flex h-full w-[220px] shrink-0 flex-col overflow-y-auto border-r border-line bg-sidebar px-4 pt-4 pb-3">
      {Ornament && <Ornament />}
      {/* 날씨 */}
      <div className="rounded-xl border border-line bg-surface px-3 py-2.5">
        <WeatherBlock weather={weather} error={weatherError} onRetry={() => void loadWeather(true)} onOpenSettings={() => setSettingsOpen(true)} />
      </div>

      {/* 시계 (누르면 모양 바꾸기) */}
      <button type="button" title="Click to switch clock style" onClick={() => void setPrefs({ clockStyle: clockStyle === 'digital' ? 'analog' : 'digital' })} className="mt-2.5 block w-full">
        <Clock style={clockStyle} size={92} />
      </button>

      <div className="mt-3.5 px-1">
        <div className="flex items-baseline gap-2">
          <span className="text-[15px] font-semibold">
            {MONTH_LONG[now.getMonth()]} {now.getDate()}
          </span>
          <span className="text-[13px] text-muted">{WEEK_LONG[now.getDay()]}</span>
        </div>
        {dayInfo(todayStr()).holiday && <div className="mt-1 text-[12px] font-medium text-sun">{dayInfo(todayStr()).holiday}</div>}
        <DayArc now={now} start={app?.dayStart ?? '08:00'} end={app?.dayEnd ?? '19:00'} />
        {p && (
          <div className="tabular mt-2 flex gap-3 text-[10.5px] text-faint">
            <span>
              Month <span className="text-muted"><RollNumber value={Math.round(p.month * 100)} />%</span>
            </span>
            <span>
              Year <span className="text-muted"><RollNumber value={Math.round(p.year * 100)} />%</span>
            </span>
          </div>
        )}
      </div>

      <div className="mt-[18px] space-y-px">
        {NAV.map((n) => {
          const active = tab === n.tab;
          return (
            <button
              key={n.tab}
              type="button"
              onClick={() => go(n.tab, n.tab === 'day' ? { day: todayStr() } : {})}
              className={`relative flex w-full items-center gap-3 rounded-md py-1.5 pr-2 pl-3 text-[13px] transition-colors ${active ? 'bg-surface font-medium text-ink' : 'text-muted hover:text-ink'}`}
            >
              {active && <span className="absolute top-1/2 left-0 h-4 w-[2px] -translate-y-1/2 rounded-full bg-accent" />}
              <Icon name={n.icon} size={15} className={active ? 'text-ink' : 'text-faint'} />
              {n.label}
              {!!counts[n.tab] && <RollNumber value={counts[n.tab]!} className="tabular ml-auto text-[11px] text-faint" />}
            </button>
          );
        })}
      </div>

      {Feature && <Feature />}

      <div className="mt-auto space-y-px border-t border-line pt-1.5">
        <button
          type="button"
          onClick={() => setChatOpen(!chatOpen)}
          className={`flex w-full items-center gap-3 rounded-md py-1.5 pr-2 pl-3 text-[13px] ${chatOpen ? 'text-ink' : 'text-muted hover:text-ink'}`}
        >
          <Icon name="chat" size={15} className={chatOpen ? 'text-accent' : 'text-faint'} />
          Claude
          <span className={`ml-auto h-1.5 w-1.5 rounded-full ${chatOpen ? 'bg-accent' : 'bg-line'}`} />
        </button>
        <button type="button" onClick={() => setSettingsOpen(true)} className="flex w-full items-center gap-3 rounded-md py-1.5 pr-2 pl-3 text-[13px] text-muted hover:text-ink">
          <Icon name="settings" size={15} className="text-faint" />
          Settings
        </button>
        {app && <div className="tabular pl-3 text-[10.5px] text-faint">v{app.version}</div>}
      </div>
    </nav>
    </div>
  );
}

/** 설정: 시계, 날씨 지역, 근무 시간, 볼트 */
export function SettingsDialog() {
  const { settingsOpen, setSettingsOpen, prefs, setPrefs, app } = useStore();
  const [city, setCity] = useState('');
  useEffect(() => setCity(prefs?.weatherCity ?? ''), [prefs?.weatherCity, settingsOpen]);
  if (!settingsOpen || !prefs) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-scrim" onClick={() => setSettingsOpen(false)}>
      <div className="settings-panel relative w-[440px] overflow-hidden rounded-2xl border shadow-2xl shadow-black/60" onClick={(e) => e.stopPropagation()}>
        <header className="settings-head relative flex items-center px-5 py-3.5">
          <h2 className="settings-title text-[14px] font-semibold">Settings</h2>
          <span className="ml-2 text-[11px] text-faint">v{app?.version}</span>
          <button type="button" onClick={() => setSettingsOpen(false)} className="ml-auto text-faint hover:text-ink" aria-label="닫기">
            <Icon name="close" size={15} />
          </button>
        </header>
        <div className="max-h-[72vh] space-y-5 overflow-y-auto px-5 py-5">
          <SettingRow label="Account">
            <Account />
          </SettingRow>
          <SettingRow label="Clock">
            <div className="flex gap-2">
              {(['digital', 'analog'] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => void setPrefs({ clockStyle: st })}
                  data-on={prefs.clockStyle === st ? '' : undefined}
                  className="settings-opt flex flex-1 flex-col items-center gap-2 rounded-xl border p-3"
                >
                  <div className="pointer-events-none flex h-[84px] w-full items-center justify-center">
                    <Clock style={st} size={80} />
                  </div>
                  <span className="text-[12px]">{st === 'digital' ? 'Digital' : 'Analog'}</span>
                </button>
              ))}
            </div>
          </SettingRow>
          <SettingRow label="Theme">
            <button
              type="button"
              role="switch"
              aria-checked={prefs.theme === 'christmas'}
              onClick={() => void setPrefs({ theme: prefs.theme === 'christmas' ? 'default' : 'christmas' })}
              data-on={prefs.theme === 'christmas' ? '' : undefined}
              className="settings-opt flex w-full items-center gap-3 rounded-xl border px-3 py-2.5 text-left"
            >
              <span className="flex-1">
                <span className="block text-[13px]">Christmas</span>
                <span className="block text-[11px] text-faint">끄면 기본 테마. 색·배경·장식이 통째로 바뀌어요</span>
              </span>
              <span className="settings-switch relative h-5 w-9 shrink-0 rounded-full transition-colors">
                <span className={`settings-knob absolute top-0.5 h-4 w-4 rounded-full transition-[left] ${prefs.theme === 'christmas' ? 'left-[18px]' : 'left-0.5'}`} />
              </span>
            </button>
          </SettingRow>
          <SettingRow label="Font">
            <div className="space-y-1.5">
              {FONTS.map((f) => {
                const on = prefs.font === f.id;
                return (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => void setPrefs({ font: f.id })}
                    data-on={on ? '' : undefined}
                    className="settings-opt flex w-full items-center gap-3 rounded-xl border px-3 py-2 text-left"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block text-[13px]" style={{ fontFamily: f.family }}>
                        {f.name}
                      </span>
                      <span className="block truncate text-[12px] text-muted" style={{ fontFamily: f.family }}>
                        Todo list · 오늘 할 일 3개 · Dec 25 14:00
                      </span>
                    </span>
                    {f.tag && <span className="settings-tag shrink-0 rounded-md border px-1.5 py-px text-[10.5px]">{f.tag}</span>}
                  </button>
                );
              })}
            </div>
          </SettingRow>
          <SettingRow label="Weather location">
            <div className="flex gap-2">
              <input
                value={city}
                onChange={(e) => setCity(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && void setPrefs({ weatherCity: city })}
                placeholder="예: 서울, 수원, 부산"
                className="settings-input flex-1 rounded-lg px-3 py-1.5 text-[13px] outline-none"
              />
              <button type="button" onClick={() => void setPrefs({ weatherCity: city })} className="settings-btn rounded-lg px-3 text-[12px]">
                Apply
              </button>
            </div>
            <p className="mt-1 text-[11px] text-faint">날씨는 Open-Meteo에서 받아와요. 보내는 정보는 지역 좌표뿐이에요.</p>
          </SettingRow>
          <SettingRow label="Working hours">
            <div className="flex items-center gap-2">
              <TimeField label="Day starts" value={prefs.dayStart} onChange={(v) => void setPrefs({ dayStart: v })} />
              <span className="text-faint">–</span>
              <TimeField label="Day ends" value={prefs.dayEnd} onChange={(v) => void setPrefs({ dayEnd: v })} />
            </div>
          </SettingRow>
          <SettingRow label="Roadmap auto schedule">
            <div className="flex flex-wrap items-center gap-1.5">
              {([
                [0, 'Off'],
                [1, '1'],
                [2, '2'],
                [3, '3'],
                [5, '5'],
                [99, 'No limit'],
              ] as const).map(([n, l]) => (
                <button
                  key={n}
                  type="button"
                  onClick={() => void setPrefs({ autoPullCap: n })}
                  data-on={prefs.autoPullCap === n ? '' : undefined}
                  className="settings-opt rounded-lg border px-2.5 py-1 text-[12px]"
                >
                  {l}
                </button>
              ))}
            </div>
            <p className="mt-1 text-[11px] text-faint">제목에 꺼내기 규칙(예: 1/day 평일)이 있으면 하루 처음 열 때 그날 할 일로 꺼내요. 하루 최대 개수예요.</p>
          </SettingRow>
          <SettingRow label="Category color">
            <div className="flex items-center gap-1.5">
              {([
                ['bar', 'Bar only'],
                ['light', 'Light'],
                ['strong', 'Strong'],
              ] as const).map(([v, l]) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => void setPrefs({ catTint: v })}
                  data-on={prefs.catTint === v ? '' : undefined}
                  className="settings-opt flex items-center gap-2 rounded-lg border px-2.5 py-1 text-[12px]"
                >
                  <span className="relative h-3.5 w-6 overflow-hidden rounded-[3px]" style={{ background: v === 'bar' ? 'transparent' : `color-mix(in srgb, #8b5cf6 ${v === 'light' ? 18 : 34}%, transparent)` }}>
                    <span className="absolute top-0.5 bottom-0.5 left-0.5 w-[2px] rounded bg-[#8b5cf6]" />
                  </span>
                  {l}
                </button>
              ))}
            </div>
          </SettingRow>
          <SettingRow label="Time alerts">
            <div className="flex items-center gap-2">
              <span className="flex-1 text-[12px] text-muted">시작 전·시작·종료 때 화면 오른쪽 아래에 떠요</span>
              <button type="button" onClick={() => void window.planner.previewAlert()} className="settings-btn shrink-0 rounded-lg px-3 py-1.5 text-[12px]">
                Preview
              </button>
            </div>
          </SettingRow>
          <SettingRow label="Data folder">
            <div className="flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate text-[12px] text-muted" title={app?.vault ?? ''}>
                {app?.vault}
              </span>
              <button type="button" onClick={() => void window.planner.showVault()} className="settings-btn shrink-0 rounded-lg px-3 py-1.5 text-[12px]">
                Open
              </button>
              <button type="button" onClick={() => void window.planner.chooseVault()} className="settings-btn shrink-0 rounded-lg px-3 py-1.5 text-[12px]">
                Change
              </button>
            </div>
          </SettingRow>
        </div>
      </div>
    </div>
  );
}

/** 동기화 상태 한마디. 잠깐 맞추는 동안은 마지막 시각을 그대로 보여 깜빡이지 않게 한다 */
function syncText(s: SyncStatus): string {
  if (s.state === 'offline') return 'Offline';
  if (s.state === 'error') return 'Error';
  if (s.state === 'other-vault') return 'Paused';
  return s.at ? new Date(s.at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : 'Syncing…';
}

/** 설정 > Account: 마지막으로 맞춘 시각과 지금 동기화 */
function SyncRow({ className }: { className: string }) {
  const sync = useStore((s) => s.sync);
  if (!sync) return null;
  const bad = sync.state === 'error' || sync.state === 'other-vault';
  return (
    <div className="flex items-center gap-2">
      <Icon name="sync" size={14} className="text-faint" />
      <span className="text-[12px] text-muted">Last sync</span>
      <span className={`tabular flex-1 text-[12px] ${bad ? 'text-warn' : 'text-faint'}`}>{syncText(sync)}</span>
      {!bad && (
        <button type="button" onClick={() => void window.planner.syncNow()} className={className}>
          Sync now
        </button>
      )}
    </div>
  );
}

const SITE = 'https://ijho-nul1l1.github.io/scheduler';

function Account() {
  const { auth, sync, account, ask } = useStore();
  const [waiting, setWaiting] = useState(false);
  // 다시 열면 앞의 시도가 취소로 끝난다. 마지막 시도가 끝났을 때만 대기를 푼다
  const attempt = useRef(0);
  const button = 'settings-btn shrink-0 rounded-lg px-3 py-1.5 text-[12px]';
  const link = 'text-[11px] text-faint hover:text-ink';
  const remove = async () => {
    const ok = await ask({
      title: '계정을 삭제할까요?',
      body: '서버에 있는 할 일, 메모, 계정 정보가 모두 지워지고 되돌릴 수 없어요. 이 PC의 볼트 파일은 남아요.',
      ok: '모두 삭제',
      cancel: '취소',
      danger: true,
    });
    if (ok) await account('deleteAccount');
  };
  const useThisVault = async () => {
    const ok = await ask({ title: '이 폴더와 동기화할까요?', body: '서버에 있는 할 일과 이 폴더의 할 일을 합쳐요.', ok: '합치기', cancel: '취소' });
    if (ok) await window.planner.syncThisVault();
  };
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        {auth.email ? (
          <>
            <span className="min-w-0 flex-1 truncate text-[13px]">{auth.email}</span>
            <button type="button" onClick={() => void account('signOut')} className={button}>
              Sign out
            </button>
          </>
        ) : (
          <>
            <span className="flex-1 text-[12px] text-muted">{waiting ? '브라우저에서 로그인을 마쳐 주세요' : '로그인하면 다른 기기와 동기화돼요'}</span>
            <button
              type="button"
              onClick={() => {
                const n = ++attempt.current;
                setWaiting(true);
                void account('signIn').finally(() => n === attempt.current && setWaiting(false));
              }}
              className={button}
            >
              {waiting ? 'Open again' : 'Sign in with Google'}
            </button>
          </>
        )}
      </div>
      {auth.email && <SyncRow className={button} />}
      {sync?.state === 'other-vault' && (
        <div className="flex items-center gap-2">
          <span className="flex-1 text-[12px] text-muted">이 계정은 다른 폴더와 동기화 중이에요: {sync.message}</span>
          <button type="button" onClick={() => void useThisVault()} className={button}>
            Sync this folder
          </button>
        </div>
      )}
      {sync?.state === 'error' && <p className="text-[12px] text-warn">동기화하지 못했어요. 잠시 뒤 다시 시도해요. ({sync.message})</p>}
      <div className="flex gap-3">
        <a href={`${SITE}/privacy`} target="_blank" rel="noreferrer" className={link}>
          개인정보처리방침
        </a>
        <a href={`${SITE}/terms`} target="_blank" rel="noreferrer" className={link}>
          이용약관
        </a>
        {auth.email && (
          <button type="button" onClick={() => void remove()} className={`${link} ml-auto`}>
            계정 삭제
          </button>
        )}
      </div>
    </div>
  );
}

function SettingRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <div className="settings-label mb-2 text-[11.5px] font-medium">{label}</div>
      {children}
    </div>
  );
}

/** 탭 상단: 제목(또는 날짜 이동) + 빠른 추가 */
/**
 * 모든 탭 공통 머리줄. 스크롤되지 않고, 배경·본문은 이 아래부터 시작한다.
 * 늘 들어가는 것: 오늘 날짜(회색 한 줄) · 빠른 추가 · 테마 장식(HeaderDecor).
 * - addDate: 빠른 추가 기본 날짜 (생략 = 오늘, null = 인박스)
 */
export function PageHeader({ title, sub, right, addDate, addPlaceholder }: { title: ReactNode; sub?: ReactNode; right?: ReactNode; addDate?: string | null; addPlaceholder?: string }) {
  const Decor = useTheme().HeaderDecor;
  useNow(); // 자정이 지나면 날짜 줄이 바뀌게
  const today = todayStr();
  const d = parseD(today);
  const holiday = dayInfo(today).holiday;
  return (
    <header className="relative z-20 shrink-0 overflow-hidden border-b border-line bg-bg px-8 pt-4 pb-4">
      {Decor && <Decor />}
      <div className="relative flex items-end gap-4">
        <SidebarToggle />
        <div className="min-w-0 flex-1">
          <div className="eyebrow">
            {WEEK_LONG[d.getDay()]}, {MONTH_LONG[d.getMonth()]} {d.getDate()}, {d.getFullYear()}
            {holiday && <span className="ml-2 text-sun">{holiday}</span>}
          </div>
          <div className="mt-1.5 text-[18px] font-semibold tracking-tight">{title}</div>
          {sub && <div className="mt-0.5 text-[12px] text-muted">{sub}</div>}
        </div>
        {right && <div className="flex shrink-0 items-center gap-3">{right}</div>}
        <QuickAdd defaultDate={addDate === undefined ? today : addDate} placeholder={addPlaceholder} className="w-[360px] shrink-0" />
      </div>
    </header>
  );
}

/** 머리줄 왼쪽 사이드바 접기/펼치기 버튼 (단축키 Ctrl+B는 App에서) */
function SidebarToggle() {
  const open = useStore((s) => s.sidebarOpen);
  const set = useStore((s) => s.setSidebarOpen);
  return (
    <button
      type="button"
      onClick={() => set(!open)}
      title={`${open ? 'Hide' : 'Show'} sidebar (Ctrl+B)`}
      aria-label={open ? 'Hide sidebar' : 'Show sidebar'}
      className="-ml-3 mb-0.5 shrink-0 self-center rounded-md p-1.5 text-faint hover:bg-hover hover:text-ink"
    >
      <Icon name="sidebar" size={17} />
    </button>
  );
}

/** 머리줄 아래 스크롤되는 본문 */
export function PageBody({ children }: { children: ReactNode }) {
  return <main className="relative min-h-0 flex-1 overflow-y-auto">{children}</main>;
}

/** 확인 창 (브라우저 기본 confirm 대신). store.ask()로 연다 */
export function ConfirmDialog() {
  const req = useStore((s) => s.confirmReq);
  const answer = useStore((s) => s.answer);
  useEffect(() => {
    if (!req) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') answer(false);
      if (e.key === 'Enter') answer(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [req, answer]);
  if (!req) return null;
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-scrim" onClick={() => answer(false)}>
      <div className="pop-in w-[360px] rounded-2xl border border-line bg-surface p-5 shadow-2xl shadow-black/60" onClick={(e) => e.stopPropagation()} role="alertdialog" aria-modal="true">
        <h2 className="text-[15px] font-semibold">{req.title}</h2>
        {req.body && <p className="mt-1.5 text-[13px] leading-relaxed text-muted">{req.body}</p>}
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" onClick={() => answer(false)} className="rounded-lg px-3.5 py-1.5 text-[13px] text-muted hover:bg-hover hover:text-ink">
            {req.cancel ?? 'Cancel'}
          </button>
          <button
            type="button"
            autoFocus
            onClick={() => answer(true)}
            className={`rounded-lg px-3.5 py-1.5 text-[13px] font-semibold ${req.danger ? 'bg-warn text-on-accent hover:brightness-110' : 'bg-accent text-on-accent hover:brightness-110'}`}
          >
            {req.ok ?? 'OK'}
          </button>
        </div>
      </div>
    </div>
  );
}

export function Toasts() {
  const { toasts, undo, dismiss } = useStore();
  return (
    <div className="pointer-events-none fixed bottom-5 left-1/2 z-50 flex -translate-x-1/2 flex-col items-center gap-2">
      {toasts.map((t) => (
        <div
          key={t.id}
          className={`pointer-events-auto flex max-w-[560px] items-center gap-3 rounded-xl border px-4 py-2.5 text-[13px] shadow-xl shadow-black/50 ${
            t.kind === 'error' ? 'border-warn/40 bg-surface text-warn' : 'border-line bg-surface-2 text-ink'
          }`}
        >
          <span className="truncate">{t.message}</span>
          {t.undoId && (
            <button type="button" onClick={() => void undo(t.undoId!)} className="shrink-0 font-semibold text-accent hover:underline">
              Undo
            </button>
          )}
          <button type="button" onClick={() => dismiss(t.id)} className="shrink-0 text-faint hover:text-ink" aria-label="닫기">
            <Icon name="close" size={13} />
          </button>
        </div>
      ))}
    </div>
  );
}
