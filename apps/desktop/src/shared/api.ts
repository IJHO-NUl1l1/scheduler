import type { FontId, ThemeId } from './themes';
import type { AddEventInput, AddTaskInput, Category, CategoryInput, DayView, HeadingPatch, HomeView, Item, MonthSummary, RoadmapView, RoutineView, SectionInput, UpdateTaskPatch, YearView } from '@scheduler/core';

/** main ↔ renderer 사이의 약속. preload가 window.planner로 노출한다. */

export type ChatMode = 'quick' | 'plan';

export interface ClaudeStatus {
  installed: boolean;
  path?: string;
  version?: string;
  /** 마지막 실행에서 인증 오류가 났으면 false. 아직 모르면 undefined */
  loggedIn?: boolean;
}

export interface AppState {
  version: string;
  vault: string | null;
  claude: ClaudeStatus;
  dayStart: string;
  dayEnd: string;
}

// ── 대시보드 위젯 레이아웃 (볼트의 .planner/layout.json) ──
export type WidgetType = 'heading' | 'now' | 'attention' | 'todayList' | 'timeline' | 'week' | 'month' | 'goals' | 'inbox' | 'record' | 'clock';
/** 12열 격자 위의 위치와 크기 (칸 단위) */
export interface GridWidget {
  id: string;
  type: WidgetType;
  x: number;
  y: number;
  w: number;
  h: number;
  options?: { clockStyle?: 'digital' | 'analog'; title?: string };
}
export interface DashLayout {
  version: 3;
  widgets: GridWidget[];
}

/** 로그인 상태. 토큰은 main 밖으로 나가지 않는다 */
export interface AuthState {
  /** 로그인하지 않았으면 null */
  email: string | null;
}

/** 동기화 상태. 로그인하지 않았으면 null */
export interface SyncStatus {
  /** other-vault: 이 계정은 이 PC에서 다른 폴더(message)와 동기화 중 */
  state: 'syncing' | 'synced' | 'offline' | 'error' | 'other-vault';
  /** 마지막으로 성공한 시각 */
  at?: string;
  message?: string;
}

/** 새 버전. 없으면 null */
export interface UpdateStatus {
  version: string;
  /** 내려받은 비율 (%) */
  percent: number;
  /** 다 받아서 설치할 수 있음 */
  ready: boolean;
  failed: boolean;
}

/** 이 PC의 화면 설정 */
export interface Prefs {
  clockStyle: 'digital' | 'analog';
  theme: ThemeId;
  font: FontId;
  weatherCity: string;
  dayStart: string;
  dayEnd: string;
  /** 할 일 줄의 카테고리 색: 막대만 / 옅게 / 진하게 */
  catTint: CatTint;
}

export type CatTint = 'bar' | 'light' | 'strong';

export interface Weather {
  place: string;
  temp: number;
  feels: number;
  /** WMO 날씨 코드 */
  code: number;
  isDay: boolean;
  max: number;
  min: number;
  /** 오늘 최대 강수 확률 (%) */
  rain: number | null;
  updatedAt: string;
}

export interface HomeData extends HomeView {
  /** 오늘부터 7일 */
  week: DayView[];
}

/** 조회: 이름 → [인자, 결과] */
export interface Queries {
  home: [[], HomeData];
  day: [[date: string], DayView];
  range: [[from: string, to: string], DayView[]];
  month: [[month: string], MonthSummary];
  year: [[year: string], YearView];
  inbox: [[], Item[]];
  roadmap: [[], RoadmapView];
  categories: [[], Category[]];
  routines: [[date: string], RoutineView[]];
}

/** 수정: 이름 → 인자. 결과는 모두 OpResult */
export interface Ops {
  quickAdd: [text: string, defaultDate: string | null];
  addTask: [input: AddTaskInput];
  addEvent: [input: AddEventInput];
  addGoal: [period: string, text: string];
  update: [ref: string, patch: UpdateTaskPatch];
  setTime: [ref: string, start?: string, end?: string];
  setKind: [ref: string, kind: 'task' | 'event' | 'allday', at?: { start: string; end?: string }];
  setMemo: [ref: string, memo: string | null];
  complete: [ref: string, done: boolean];
  move: [ref: string, toDate: string | null];
  /** 같은 날 안 순서 바꾸기: target 앞/뒤로 (하위까지 블록째) */
  reorder: [ref: string, targetRef: string, position: 'before' | 'after'];
  remove: [ref: string];
  headline: [date: string, text: string | null];

  // 로드맵 (move는 로드맵 항목이면 '꺼내기'로 동작한다)
  addRoadmapItem: [section: string, heading: string | null, subheading: string | null, text: string];
  addSection: [input: SectionInput];
  updateSection: [name: string, patch: Omit<Partial<SectionInput>, 'name'>];
  renameSection: [name: string, to: string];
  deleteSection: [name: string];
  addHeading: [section: string, name: string, parent: string | null];
  updateHeading: [section: string, heading: string, subheading: string | null, patch: HeadingPatch];
  upsertCategory: [input: CategoryInput & { renameTo?: string }];
  removeCategory: [tag: string];
  /** 로드맵 항목(ref)을 복사하거나 text로 루틴 추가 */
  addEveryday: [ref: string | null, text: string | null];
  routineDone: [id: string, date: string, done: boolean];
}

export interface OpResult {
  /** 사용자에게 보여줄 한 줄 */
  message: string;
  /** 있으면 되돌릴 수 있음 */
  undoId?: string;
  /** 작업 후 항목 (편집 패널 갱신용) */
  item?: Item;
}

export interface TurnUsage {
  model: string;
  turns: number;
  ms: number;
  input: number;
  cacheWrite: number;
  cacheRead: number;
  output: number;
}

export type ChatEvent =
  | { type: 'start'; id: string; mode: ChatMode; injectedState: boolean }
  | { type: 'text'; id: string; delta: string }
  | { type: 'tool'; id: string; name: string; summary: string }
  | { type: 'done'; id: string; text: string; usage: TurnUsage; sessionTurns: number }
  | { type: 'error'; id: string; kind: 'missing' | 'auth' | 'cancelled' | 'other'; message: string }
  | { type: 'reset'; reason: string };

export interface UsageSummary {
  today: { requests: number; input: number; output: number };
  session: { turns: number; lastContext: number };
}

export interface VaultChange {
  files: string[];
  /** 앱이 아닌 곳(Claude, Obsidian, git 등)에서 바뀜 */
  external: boolean;
}

export interface PlannerApi {
  getState(): Promise<AppState>;
  chooseVault(): Promise<string | null>;
  /** 볼트 폴더를 탐색기로 연다 */
  showVault(): Promise<void>;
  /** 다른 볼트가 열림 (계정이 바뀜, 폴더를 바꿈) */
  onVaultOpened(cb: () => void): () => void;
  query<K extends keyof Queries>(name: K, ...args: Queries[K][0]): Promise<Queries[K][1]>;
  op<K extends keyof Ops>(name: K, ...args: Ops[K]): Promise<OpResult>;
  undo(id: string): Promise<OpResult>;
  onVaultChanged(cb: (c: VaultChange) => void): () => void;

  chatSend(text: string, mode: ChatMode): Promise<void>;
  chatCancel(): Promise<void>;
  chatReset(): Promise<void>;
  onChatEvent(cb: (e: ChatEvent) => void): () => void;
  getUsage(): Promise<UsageSummary>;
  openClaudeLogin(): Promise<void>;
  recheckClaude(): Promise<ClaudeStatus>;

  getLayout(): Promise<DashLayout | null>;
  saveLayout(layout: DashLayout): Promise<void>;
  getPrefs(): Promise<Prefs>;
  setPrefs(patch: Partial<Prefs>): Promise<Prefs>;
  getWeather(force?: boolean): Promise<Weather>;
  previewAlert(): Promise<void>;

  getAuth(): Promise<AuthState>;
  signIn(): Promise<AuthState>;
  signOut(): Promise<AuthState>;
  /** 계정과 서버 데이터를 모두 지운다 */
  deleteAccount(): Promise<AuthState>;
  getSync(): Promise<SyncStatus | null>;
  syncNow(): Promise<void>;
  /** 지금 연 볼트를 이 계정과 동기화한다 */
  syncThisVault(): Promise<void>;
  onSyncChanged(cb: (s: SyncStatus | null) => void): () => void;

  getUpdate(): Promise<UpdateStatus | null>;
  /** 앱을 끄고 새 버전을 설치한 뒤 다시 켠다 */
  installUpdate(): Promise<void>;
  onUpdateChanged(cb: (s: UpdateStatus) => void): () => void;
  onAuthChanged(cb: (s: AuthState) => void): () => void;
}

/** IPC 채널 이름 */
export const CH = {
  getState: 'state:get',
  chooseVault: 'vault:choose',
  showVault: 'vault:show',
  vaultOpened: 'vault:opened',
  query: 'query',
  op: 'op',
  undo: 'undo',
  previewAlert: 'alert:preview',
  vaultChanged: 'vault:changed',
  chatSend: 'chat:send',
  chatCancel: 'chat:cancel',
  chatReset: 'chat:reset',
  chatEvent: 'chat:event',
  getUsage: 'usage:get',
  openClaudeLogin: 'claude:login',
  recheckClaude: 'claude:recheck',
  getLayout: 'layout:get',
  saveLayout: 'layout:save',
  getPrefs: 'prefs:get',
  setPrefs: 'prefs:set',
  getWeather: 'weather:get',
  getAuth: 'auth:get',
  signIn: 'auth:signIn',
  signOut: 'auth:signOut',
  authChanged: 'auth:changed',
  deleteAccount: 'auth:delete',
  getSync: 'sync:get',
  syncNow: 'sync:now',
  syncThisVault: 'sync:thisVault',
  syncChanged: 'sync:changed',
  getUpdate: 'update:get',
  installUpdate: 'update:install',
  updateChanged: 'update:changed',
} as const;
