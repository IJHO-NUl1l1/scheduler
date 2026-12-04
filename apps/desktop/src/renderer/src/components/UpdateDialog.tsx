import { useEffect, useState } from 'react';
import type { UpdateStatus } from '@shared/api';
import { useStore } from '../store';
import { useTheme } from '../themes';
import { Icon, Progress } from './ui';

/** 새 버전 알림. 다른 창과 인트로까지 덮는 맨 위 레이어 */
export function UpdateDialog() {
  const version = useStore((s) => s.app?.version);
  const Decor = useTheme().CardDecor;
  const [update, setUpdate] = useState<UpdateStatus | null>(null);
  /** "나중에"를 누른 버전. 앱을 다시 켜면 다시 알린다 */
  const [skipped, setSkipped] = useState<string | null>(null);
  const [started, setStarted] = useState(false);

  useEffect(() => {
    void window.planner.getUpdate().then((s) => s && setUpdate(s));
    return window.planner.onUpdateChanged(setUpdate);
  }, []);

  if (!update || skipped === update.version) return null;
  const busy = started && !update.failed;
  const start = () => {
    setStarted(true);
    setUpdate({ ...update, failed: false });
    void window.planner.installUpdate();
  };
  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center bg-scrim">
      <div className="pop-in widget-frame relative w-[380px] overflow-hidden rounded-2xl border border-line bg-surface p-6 text-center shadow-2xl shadow-black/60" role="alertdialog" aria-modal="true" aria-labelledby="update-title">
        {Decor && <Decor id="update" />}
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-accent-soft text-accent">
          <Icon name="sync" size={22} />
        </div>
        <h2 id="update-title" className="mt-4 text-[16px] font-semibold">
          새 버전이 나왔어요
        </h2>
        <p className="tabular mt-1.5 flex items-center justify-center gap-2 text-[13px] text-muted">
          v{version} <Icon name="arrow" size={13} className="text-faint" /> <span className="font-semibold text-accent">v{update.version}</span>
        </p>
        <p className="mt-3 text-[12.5px] leading-relaxed text-balance break-keep text-muted">
          {update.failed ? '업데이트를 받지 못했어요. 인터넷 연결을 확인하고 다시 눌러 주세요.' : busy ? (update.ready ? '설치하고 있어요. 잠시 뒤 앱이 다시 켜져요.' : '새 버전을 받고 있어요.') : '앱이 잠깐 꺼졌다가 새 버전으로 다시 켜져요. 할 일은 그대로 남아요.'}
        </p>
        {busy ? (
          <Progress value={update.percent / 100} className="mt-5" />
        ) : (
          <div className="mt-5 flex gap-2">
            <button type="button" onClick={() => setSkipped(update.version)} className="flex-1 rounded-lg bg-surface-2 py-2 text-[13px] text-muted hover:bg-hover hover:text-ink">
              나중에
            </button>
            <button type="button" onClick={start} className="flex-[1.4] rounded-lg bg-accent py-2 text-[13px] font-semibold text-on-accent hover:brightness-110">
              지금 업데이트
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
