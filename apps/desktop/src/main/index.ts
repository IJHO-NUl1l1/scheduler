import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, powerMonitor, shell, Tray } from 'electron';
import appIconPng from '../../resources/icon.png?asset';
import trayPng from '../../resources/tray.png?asset';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { VaultError, autoPull, toDateString, type Vault } from '@scheduler/core';
import { CH, type AppState, type ChatMode, type Ops, type Prefs, type Queries, type VaultChange } from '../shared/api';
import { getWeather, setWeatherCity } from './weather';
import { makeOps, makeQueries } from './handlers';
import { AlertScheduler } from './alerts';
import { AuthService } from './auth';
import { tokenStore } from './token-store';
import { ClaudeChat } from './claude';
import { PlannerService } from './planner';
import { dataDir, loadSettings, saveSettings } from './settings';
import { SyncEngine } from './sync';
import { supabaseRemote } from './sync-remote';
import { Updates } from './update';
import { accountVault, defaultVault, ownedByOther } from './vaults';
import { NATIVE_THEMES } from '../shared/themes';

// 개발 실행(pnpm dev)은 설치본과 이름을 달리한다: 데이터 폴더(%APPDATA%\Scheduler Dev)·한 번에 하나 잠금·로그인·동기화가 모두 따로.
// 같은 이름이면 설치본이 떠 있을 때 dev가 잠금을 못 얻어 꺼지고 설치본 창만 뜬다
const DEV = !app.isPackaged;
app.setName(DEV ? 'Scheduler Dev' : 'Scheduler');
// 개발용: 별도 데이터 폴더로 실행 (실행 중인 앱과 겹치지 않게, 화면 확인용)
if (process.env['SCHEDULER_USER_DATA']) app.setPath('userData', process.env['SCHEDULER_USER_DATA']);
const here = path.dirname(fileURLToPath(import.meta.url));
// 설치본은 함께 넣은 MCP 서버를, 개발 중에는 워크스페이스의 빌드 결과를 쓴다
const MCP_ENTRY = app.isPackaged ? path.join(process.resourcesPath, 'mcp.cjs') : path.resolve(here, '../../../../packages/mcp-server/dist/index.js');

let win: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitting = false;
/** 암호화 저장소를 쓰므로 app ready 뒤에 만든다 */
let auth: AuthService;
let sync: { engine: SyncEngine; user: string; vault: Vault } | null = null;

const send = (channel: string, payload: unknown) => win?.webContents.send(channel, payload);

const planner = new PlannerService((change: VaultChange) => {
  chat.markDirty();
  send(CH.vaultChanged, change);
  void alerts.tick();
  sync?.engine.changed();
});
const chat = new ClaudeChat(() => planner.vault, MCP_ENTRY, (e) => send(CH.chatEvent, e));
const alerts = new AlertScheduler(() => planner.vault, () => showWindow());

function vaultOrThrow() {
  if (!planner.vault) throw new VaultError('볼트가 열려 있지 않음');
  return planner.vault;
}

const vaultsDir = () => path.join(dataDir(), 'vaults');

function openVault(dir: string): void {
  planner.open(dir);
  saveSettings({ vault: dir });
  chat.reset('다른 폴더를 열어서 새 대화');
  void alerts.tick();
  send(CH.vaultOpened, null);
  void autoPullToday();
}

/**
 * 로드맵 꺼내기 규칙(📥) 자동 실행: 볼트마다 하루 한 번 (docs/vault-format.md "꺼내기").
 * 앱을 켤 때·볼트를 열 때·절전에서 깰 때, 그리고 날짜가 바뀌는 것을 10분마다 확인한다.
 * 쓴 파일은 감시로 화면에 반영된다. 되돌리기 기록은 남기지 않는다 (사용자가 한 작업이 아님).
 */
let autoPulling = false;
async function autoPullToday(): Promise<void> {
  const v = planner.vault;
  const s = loadSettings();
  if (!v || autoPulling || !s.autoPullCap) return;
  const today = toDateString(new Date());
  if (s.autoPullDone[v.root] === today) return;
  autoPulling = true;
  try {
    await planner.exclusive(() => autoPull(v, today, s.autoPullCap >= 99 ? undefined : s.autoPullCap));
    saveSettings({ autoPullDone: { ...loadSettings().autoPullDone, [v.root]: today } });
  } catch (e) {
    console.error('[auto pull]', e);
  } finally {
    autoPulling = false;
  }
}

const accountOf = (user: { id: string; email?: string }) => (user.email ?? user.id).toLowerCase();

/** 로그인한 계정의 폴더를 연다. 계정마다 폴더가 달라서 할 일이 섞이지 않는다 */
function openAccountVault(account: string): void {
  if (!planner.vault || process.env['PLANNER_VAULT']) return;
  const { vaults } = loadSettings();
  const dir = accountVault(account, planner.vault.root, vaults, vaultsDir());
  if (path.relative(dir, planner.vault.root) !== '') {
    void sync?.engine.stop();
    sync = null;
    openVault(dir);
  }
  if (!vaults[account]) saveSettings({ vaults: { ...vaults, [account]: dir } });
}

const syncDir = (user: string) => path.join(dataDir(), 'sync', user);

/** 로그인 상태나 볼트가 바뀌면 동기화를 새로 시작하거나 멈춘다 */
async function updateSync(): Promise<void> {
  // 화면 확인용 실행과, 평소 데이터 폴더로 다른 볼트를 잠깐 연 경우는 동기화하지 않는다
  if (process.env['SCHEDULER_SCREENSHOT'] || (process.env['PLANNER_VAULT'] && !process.env['SCHEDULER_USER_DATA'])) return;
  const signedIn = await auth.user();
  const user = signedIn?.id;
  if (signedIn) {
    try {
      openAccountVault(accountOf(signedIn));
    } catch (e) {
      // 폴더가 있는 드라이브가 빠진 경우 등. 엉뚱한 폴더와 동기화하지 않는다
      void sync?.engine.stop();
      sync = null;
      send(CH.syncChanged, { state: 'error', message: (e as Error).message });
      return;
    }
  }
  const vault = planner.vault;
  if (sync && sync.user === user && sync.vault === vault) return;
  void sync?.engine.stop();
  sync = null;
  send(CH.syncChanged, null);
  if (!user || !vault) return;
  const engine = new SyncEngine({
    vault,
    dir: syncDir(user),
    remote: supabaseRemote(auth.client, user),
    exclusive: (fn) => planner.exclusive(fn),
    onStatus: (s) => send(CH.syncChanged, s),
  });
  sync = { engine, user, vault };
  await engine.start();
}

const updates = new Updates((s) => send(CH.updateChanged, s));

function showWindow(): void {
  // 트레이에서 다시 열 때 새 버전 확인 (창을 닫아도 앱은 트레이에서 계속 돌기 때문)
  if (!win?.isVisible()) updates.recheck();
  if (!win) createWindow();
  win?.show();
  win?.focus();
}

/** 트레이 아이콘: 16x16 원을 직접 그린다 (이미지 파일 없이) */
/** 트레이 아이콘 (작은 크기용 단순한 모양). 그림은 scripts/make-icon.py가 만든다 */
function trayIcon() {
  // 32px 그대로 넘기면 Windows가 화면 배율(16·24·32px)에 맞춰 줄인다
  return nativeImage.createFromPath(trayPng);
}

function createTray(): void {
  tray = new Tray(trayIcon());
  tray.setToolTip(app.getName());
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Open', click: () => showWindow() },
      { type: 'separator' },
      {
        label: 'Quit',
        click: () => {
          quitting = true;
          app.quit();
        },
      },
    ]),
  );
  tray.on('click', () => showWindow());
}

/**
 * 창이 넓어지면 화면 전체를 같은 비율로 확대한다 (글씨·칸·아이콘·트리 모두).
 * 기준 1440×900 = 100%. 가로·세로 중 덜 늘어난 쪽에 맞춘다 (넓기만 한 화면에서 세로가 모자라지 않게).
 * 기준보다 작으면 줄이지 않는다. 최대 200%.
 */
const BASE_WIDTH = 1440;
const BASE_HEIGHT = 900;
function autoZoom(w: BrowserWindow): void {
  let t: NodeJS.Timeout | undefined;
  const apply = () => {
    if (w.isDestroyed()) return;
    const [cw = BASE_WIDTH, ch = BASE_HEIGHT] = w.getContentSize();
    const f = Math.min(2, Math.max(1, Math.min(cw / BASE_WIDTH, ch / BASE_HEIGHT)));
    w.webContents.setZoomFactor(Math.round(f * 100) / 100);
  };
  w.on('resize', () => {
    clearTimeout(t);
    t = setTimeout(apply, 80);
  });
  w.webContents.on('did-finish-load', apply);
}

function createWindow(): void {
  // 개발용: SCHEDULER_WINDOW=1920x1080 으로 창 크기 지정 (자동 확대 확인)
  const [ww, wh] = (process.env['SCHEDULER_WINDOW'] ?? '1440x900').split('x').map(Number);
  win = new BrowserWindow({
    width: ww || 1440,
    height: wh || 900,
    minWidth: 960,
    minHeight: 640,
    show: false,
    backgroundColor: NATIVE_THEMES[loadSettings().theme]?.bg ?? NATIVE_THEMES.default.bg,
    title: app.getName(),
    icon: appIconPng,
    webPreferences: {
      preload: path.join(here, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: !process.env['SCHEDULER_SCREENSHOT'],
      // 화면 확인용 실행: 창을 띄우지 않고 내부 버퍼에 그린다
      offscreen: !!process.env['SCHEDULER_SCREENSHOT'],
    },
  });
  // 화면 확인용 실행(SCHEDULER_SCREENSHOT)에서는 창을 띄우지 않는다 (사용 중인 화면을 방해하지 않게)
  if (!process.env['SCHEDULER_SCREENSHOT']) win.on('ready-to-show', () => win?.show());
  if (!app.isPackaged) {
    // 개발 중에는 renderer 오류를 터미널로
    win.webContents.on('console-message', (e) => {
      if (e.level === 'error' || e.level === 'warning') console.error(`[renderer:${e.level}] ${e.message}`);
    });
    win.webContents.on('render-process-gone', (_e, d) => console.error('[renderer gone]', d.reason));
  }
  // 닫기 = 트레이로 숨김 (알림을 계속 받기 위해)
  win.on('close', (e) => {
    if (!quitting) {
      e.preventDefault();
      win?.hide();
    }
  });
  win.on('closed', () => {
    win = null;
  });
  autoZoom(win);
  // 메뉴줄 없음: Alt를 눌러도 파일·편집·보기 메뉴가 뜨지 않게
  win.removeMenu();
  if (!app.isPackaged) {
    // 메뉴가 없으니 개발자 도구는 F12 / Ctrl+Shift+I로 직접 연다 (개발 중에만)
    win.webContents.on('before-input-event', (e, input) => {
      if (input.type !== 'keyDown') return;
      if (input.key === 'F12' || (input.control && input.shift && input.key.toLowerCase() === 'i')) {
        win?.webContents.toggleDevTools();
        e.preventDefault();
      }
    });
  }
  win.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url);
    return { action: 'deny' };
  });
  const devUrl = process.env['ELECTRON_RENDERER_URL'];
  if (devUrl) void win.loadURL(devUrl);
  else void win.loadFile(path.join(here, '../renderer/index.html'));
}

function registerIpc(): void {
  const handle = <A extends unknown[], R>(ch: string, fn: (...args: A) => Promise<R> | R) =>
    ipcMain.handle(ch, (_e, ...args) => fn(...(args as A)));

  handle(CH.getState, (): AppState => {
    const s = loadSettings();
    return { version: app.getVersion(), vault: planner.vault?.root ?? null, claude: chat.status, dayStart: s.dayStart, dayEnd: s.dayEnd };
  });

  handle(CH.chooseVault, async () => {
    const r = await dialog.showOpenDialog(win!, {
      title: '할 일을 저장할 폴더 선택',
      properties: ['openDirectory', 'createDirectory'],
    });
    const dir = r.filePaths[0];
    if (r.canceled || !dir) return null;
    const user = await auth.user();
    if (user) {
      const { vaults } = loadSettings();
      if (ownedByOther(dir, accountOf(user), vaults)) {
        dialog.showErrorBox('이 폴더는 쓸 수 없어요', '다른 계정이 쓰는 폴더예요. 할 일이 섞이지 않게 다른 폴더를 골라 주세요.');
        return null;
      }
      openVault(dir);
      saveSettings({ vaults: { ...vaults, [accountOf(user)]: dir } });
    } else openVault(dir);
    void updateSync();
    return dir;
  });

  handle(CH.showVault, async () => {
    await shell.openPath(vaultOrThrow().root);
  });

  const queries = makeQueries(() => planner.vault);
  const ops = makeOps(planner);
  handle(CH.query, (name: keyof Queries, args: unknown[]) => {
    const fn = queries[name] as ((...a: unknown[]) => Promise<unknown>) | undefined;
    if (!fn) throw new Error(`알 수 없는 조회: ${String(name)}`);
    return fn(...args);
  });
  // 수정은 AI 없이 앱이 직접 처리 (토큰 0)
  handle(CH.op, (name: keyof Ops, args: unknown[]) => {
    const fn = ops[name] as ((...a: unknown[]) => Promise<unknown>) | undefined;
    if (!fn) throw new Error(`알 수 없는 작업: ${String(name)}`);
    return fn(...args);
  });
  handle(CH.undo, async (id: string) => {
    await planner.undo(id);
    return { message: '되돌림' };
  });

  // 대시보드 레이아웃은 볼트에 저장 (기기 간 같은 화면)
  const layoutFile = () => (planner.vault ? path.join(planner.vault.root, '.planner', 'layout.json') : null);
  handle(CH.getLayout, () => {
    const f = layoutFile();
    if (!f || !existsSync(f)) return null;
    try {
      const j = JSON.parse(readFileSync(f, 'utf8')) as { version?: number; sections?: unknown };
      return j.version === 2 || j.version === 3 ? j : null;
    } catch {
      return null;
    }
  });
  handle(CH.saveLayout, (layout: unknown) => {
    const f = layoutFile();
    if (!f) return;
    mkdirSync(path.dirname(f), { recursive: true });
    writeFileSync(f, `${JSON.stringify(layout, null, 2)}
`, 'utf8');
  });
  const prefs = (): Prefs => {
    const s = loadSettings();
    return { clockStyle: s.clockStyle, theme: s.theme, font: s.font, weatherCity: s.weatherCity, dayStart: s.dayStart, dayEnd: s.dayEnd, autoPullCap: s.autoPullCap, catTint: s.catTint };
  };
  handle(CH.getPrefs, prefs);
  handle(CH.setPrefs, (patch: Partial<Prefs>) => {
    if (patch.weatherCity !== undefined && patch.weatherCity !== loadSettings().weatherCity) setWeatherCity(patch.weatherCity);
    const { weatherCity: _w, ...rest } = patch;
    saveSettings(rest);
    if (patch.theme) win?.setBackgroundColor(NATIVE_THEMES[patch.theme].bg);
    // 알림 창을 바뀐 테마·글꼴로 미리 다시 만들어 둔다
    if (patch.theme || patch.font) alerts.warm();
    // 자동 꺼내기를 켜거나 늘리면 오늘 것을 다시 확인
    if (patch.autoPullCap !== undefined) {
      const v = planner.vault;
      if (v) saveSettings({ autoPullDone: { ...loadSettings().autoPullDone, [v.root]: '' } });
      void autoPullToday();
    }
    return prefs();
  });
  handle(CH.getWeather, (force?: boolean) => getWeather(force));
  handle(CH.previewAlert, () => alerts.preview());

  handle(CH.getAuth, () => auth.state());
  handle(CH.signIn, async () => {
    const s = await auth.signIn();
    if (s.email) showWindow();
    return s;
  });
  handle(CH.signOut, () => auth.signOut());
  handle(CH.deleteAccount, async () => {
    const user = await auth.user();
    if (!user) return auth.state();
    await sync?.engine.stop();
    sync = null;
    try {
      await auth.deleteAccount();
    } finally {
      void updateSync();
    }
    // 동기화용 사본과 백업도 지운다. 볼트 파일은 남긴다
    await rm(syncDir(user.id), { recursive: true, force: true });
    return auth.state();
  });

  handle(CH.getUpdate, () => updates.status);
  handle(CH.installUpdate, () => updates.install());

  handle(CH.getSync, () => sync?.engine.status ?? null);
  handle(CH.syncNow, () => sync?.engine.sync());
  handle(CH.syncThisVault, async () => {
    if (!sync) return;
    const { engine, user } = sync;
    await engine.stop();
    sync = null;
    await rm(path.join(syncDir(user), 'state.json'), { force: true });
    await updateSync();
  });

  handle(CH.chatSend, (text: string, mode: ChatMode) => {
    void chat.send(text, mode);
  });
  handle(CH.chatCancel, () => chat.cancel());
  handle(CH.chatReset, () => chat.reset());
  handle(CH.getUsage, () => chat.usage());
  handle(CH.recheckClaude, () => chat.checkInstall());
  // -p 모드에서는 /login을 쓸 수 없어서, 터미널에서 Claude Code를 열어 로그인하게 한다
  handle(CH.openClaudeLogin, () => {
    const exe = chat.status.path;
    if (!exe) return;
    spawn('cmd.exe', ['/c', 'start', '"Claude 로그인"', 'cmd', '/k', `"${exe}"`], { detached: true, stdio: 'ignore', windowsVerbatimArguments: true }).unref();
  });
}

/**
 * 한 번에 하나만 실행. 이미 떠 있으면 그 창을 보여 주고 끝낸다.
 * 개발 중(electron-vite --watch)에는 코드가 바뀔 때 예전 앱을 끄고 새로 켜는데, 예전 앱이 다 꺼지기 전에
 * 새 앱이 먼저 뜨면 잠금을 못 얻어 바로 꺼져 버린다 (그러면 예전 코드가 계속 떠 있다).
 * 그래서 개발 중에는 잠깐(최대 3초) 기다리며 다시 시도한다.
 */
async function acquireSingleInstance(): Promise<boolean> {
  if (app.requestSingleInstanceLock()) return true;
  if (app.isPackaged) return false;
  for (let i = 0; i < 15; i++) {
    await new Promise((r) => setTimeout(r, 200));
    if (app.requestSingleInstanceLock()) return true;
  }
  return false;
}

void acquireSingleInstance().then((gotLock) => {
  if (!gotLock) {
    app.quit();
    return;
  }
  app.on('second-instance', () => showWindow());
  void app.whenReady().then(() => {
    // 설치 파일(electron-builder appId)과 같아야 작업 표시줄·바로가기 아이콘이 한 앱으로 묶인다
    app.setAppUserModelId(DEV ? 'com.scheduler.desktop.dev' : 'com.scheduler.desktop');
    auth = new AuthService({
      store: tokenStore,
      openUrl: (url) => shell.openExternal(url),
      onChange: (s) => {
        send(CH.authChanged, s);
        void updateSync();
      },
    });
    powerMonitor.on('resume', () => {
      void sync?.engine.sync();
      void autoPullToday();
    });
    setInterval(() => void autoPullToday(), 10 * 60_000);
    registerIpc();
    const s = loadSettings();
    // 개발용: PLANNER_VAULT가 있으면 저장된 설정 대신 그 볼트를 연다 (설정에는 저장하지 않음)
    const devVault = process.env['PLANNER_VAULT'];
    if (devVault) planner.open(devVault);
    else {
      // 처음 실행이면 폴더를 자동으로 만든다. 저장된 폴더를 못 열면(드라이브가 빠짐 등) 설정은 두고 기본 폴더로 시작한다
      const first = defaultVault(vaultsDir());
      try {
        planner.open(s.vault ?? first);
        if (!s.vault) saveSettings({ vault: first });
      } catch {
        planner.open(first);
      }
    }
    void updateSync();
    void autoPullToday();
    chat.checkInstall();
    createWindow();
    createTray();
    alerts.start();
    updates.start();

    // 개발용: 화면을 PNG로 저장하고 종료 (UI 확인용)
    const shot = process.env['SCHEDULER_SCREENSHOT'];
    if (shot) {
      win?.webContents.once('did-finish-load', () => {
        const pre = process.env['SCHEDULER_SCREENSHOT_PRE'];
        if (pre) setTimeout(() => void win!.webContents.executeJavaScript(pre), 1500);
        setTimeout(async () => {
          const js = process.env['SCHEDULER_SCREENSHOT_JS'];
          if (js) await win!.webContents.executeJavaScript(js);
          const scroll = process.env['SCHEDULER_SCREENSHOT_SCROLL'];
          if (scroll) {
            await win!.webContents.executeJavaScript(`document.querySelector('main').scrollTop = ${Number(scroll)}`);
            await new Promise((r) => setTimeout(r, 300));
          }
          // 숨긴 창은 다시 그리지 않으므로 강제로 다시 그린 뒤 캡처
          win!.webContents.invalidate();
          await new Promise((r) => setTimeout(r, 300));
          const img = await win!.webContents.capturePage();
          writeFileSync(shot, img.toPNG());
          quitting = true;
          app.quit();
        }, Number(process.env['SCHEDULER_SCREENSHOT_DELAY'] ?? 2500));
      });
    }
  });
  app.on('before-quit', () => {
    quitting = true;
    chat.cancel();
    alerts.stop();
    void sync?.engine.stop();
    auth?.dispose();
    planner.close();
  });
  app.on('window-all-closed', () => {
    // 트레이에 남는다
  });
});
