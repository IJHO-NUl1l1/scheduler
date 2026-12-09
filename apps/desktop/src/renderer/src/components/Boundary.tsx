import { Component, type ReactNode } from 'react';

interface Props {
  /** 바뀌면 오류 상태를 풀고 다시 그린다 (탭, 편집 항목 등) */
  resetKey?: string;
  /** 오류 때 보여줄 것. 없으면 기본 안내 */
  fallback?: ReactNode;
  children: ReactNode;
}

/**
 * 한 부분에서 렌더 오류가 나도 앱 전체가 빈 화면이 되지 않게 그 부분만 막는다.
 * 오류는 콘솔(개발 도구)에 남긴다.
 */
export class Boundary extends Component<Props, { error: Error | null; key: string | undefined }> {
  override state = { error: null as Error | null, key: this.props.resetKey };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  static getDerivedStateFromProps(props: Props, state: { error: Error | null; key: string | undefined }) {
    return props.resetKey !== state.key ? { error: null, key: props.resetKey } : null;
  }

  override componentDidCatch(error: Error): void {
    console.error('[ui]', error);
  }

  override render(): ReactNode {
    if (!this.state.error) return this.props.children;
    if (this.props.fallback !== undefined) return this.props.fallback;
    return (
      <div className="m-auto flex flex-col items-center gap-3 p-8 text-center">
        <p className="text-[14px] text-muted">화면을 그리다 문제가 생겼어요.</p>
        <p className="max-w-md text-[12px] break-all text-faint">{this.state.error.message}</p>
        <button className="rounded-lg bg-accent px-3 py-1.5 text-[13px] text-on-accent" onClick={() => location.reload()}>
          다시 불러오기
        </button>
      </div>
    );
  }
}
