import { app } from 'electron';
import electronUpdater from 'electron-updater';
import type { UpdateStatus } from '../shared/api';

const CHECK_INTERVAL = 6 * 3600_000;

/** 새 버전을 찾아 미리 받아 둔다. 화면의 "지금 업데이트"를 누르거나 앱을 끝낼 때 설치된다 (설치본에서만 동작) */
export class Updates {
  status: UpdateStatus | null = null;
  /** 다 받기 전에 "지금 업데이트"를 누름 */
  private wanted = false;

  constructor(private readonly onStatus: (s: UpdateStatus) => void) {}

  start(): void {
    if (!app.isPackaged) return;
    const updater = electronUpdater.autoUpdater;
    if (process.env['SCHEDULER_SCREENSHOT']) {
      // 화면 확인용 실행이 이 PC의 설치본을 업데이트하지 않게
      updater.autoDownload = false;
      updater.autoInstallOnAppQuit = false;
    }
    updater.on('update-available', (i) => this.set({ version: i.version, percent: 0, ready: false, failed: false }));
    updater.on('download-progress', (p) => this.patch({ percent: p.percent }));
    updater.on('update-downloaded', () => {
      this.patch({ percent: 100, ready: true });
      if (this.wanted) this.install();
    });
    updater.on('error', () => {
      this.wanted = false;
      this.patch({ failed: true });
    });
    this.check();
    setInterval(() => !this.status?.ready && this.check(), CHECK_INTERVAL);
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
