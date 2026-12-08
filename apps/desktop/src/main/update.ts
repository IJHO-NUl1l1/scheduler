import { app } from 'electron';
import electronUpdater from 'electron-updater';
import type { UpdateStatus } from '../shared/api';

const CHECK_INTERVAL = 6 * 3600_000;
/** 창을 다시 열 때 확인: 너무 자주 묻지 않게 이 간격 안에서는 건너뛴다 */
const RECHECK_GAP = 60_000;

/** 새 버전을 찾아 미리 받아 둔다. 화면의 "지금 업데이트"를 누르거나 앱을 끝낼 때 설치된다 (설치본에서만 동작) */
export class Updates {
  status: UpdateStatus | null = null;
  /** 다 받기 전에 "지금 업데이트"를 누름 */
  private wanted = false;
  private started = false;
  private lastCheck = 0;

  constructor(private readonly onStatus: (s: UpdateStatus) => void) {}

  start(): void {
    if (!app.isPackaged) return;
    const updater = electronUpdater.autoUpdater;
    if (process.env['SCHEDULER_SCREENSHOT']) {
      // 화면 확인용 실행이 이 PC의 설치본을 업데이트하지 않게
      updater.autoDownload = false;
      updater.autoInstallOnAppQuit = false;
    }
    updater.on('update-available', (i) => {
      // 받아 둔 것과 같은 버전이면 그대로 (다시 확인할 때마다 안내가 '받는 중'으로 돌아가지 않게)
      if (this.status?.ready && this.status.version === i.version) return;
      this.set({ version: i.version, percent: 0, ready: false, failed: false });
    });
    updater.on('download-progress', (p) => this.patch({ percent: p.percent }));
    updater.on('update-downloaded', () => {
      this.patch({ percent: 100, ready: true });
      if (this.wanted) this.install();
    });
    updater.on('error', () => {
      this.wanted = false;
      this.patch({ failed: true });
    });
    this.started = true;
    this.check();
    // 받아 둔 업데이트가 있어도 계속 확인한다: 그 사이 더 새 버전이 나오면 그것을 받는다
    setInterval(() => this.check(), CHECK_INTERVAL);
  }

  /** 트레이에 숨어 있던 창을 다시 열 때: 앱을 껐다 켜지 않아도 새 버전 안내가 뜨게 */
  recheck(): void {
    if (!this.started || Date.now() - this.lastCheck < RECHECK_GAP) return;
    this.check();
  }

  /** 앱을 끄고 설치한 뒤 다시 켠다. 아직 받는 중이면 다 받은 뒤에 */
  install(): void {
    if (!this.status) return;
    if (this.status.ready) electronUpdater.autoUpdater.quitAndInstall(true, true);
    else {
      this.wanted = true;
      if (this.status.failed) this.check();
    }
  }

  private check(): void {
    this.lastCheck = Date.now();
    // 오류는 'error' 이벤트로도 온다
    electronUpdater.autoUpdater.checkForUpdates().catch((e: unknown) => console.warn('[update]', e));
  }

  private patch(p: Partial<UpdateStatus>): void {
    if (this.status) this.set({ ...this.status, ...p });
  }

  private set(s: UpdateStatus): void {
    this.status = s;
    this.onStatus(s);
  }
}
