/**
 * 목표 달성 게이지 (가로 막대). 목표 화면 카드·연간 한눈에·대시보드 위젯이 같이 쓴다.
 * 색과 모양은 테마가 CSS로 정한다 (styles.css "목표 게이지"):
 * - 기본: 차분한 초록 단색, 크리스마스: 가라앉은 벽돌빨강 단색 (광·줄무늬 없음)
 * - 처음엔 0에서 서서히 차오르고, 값이 바뀌면 그 자리에서 이어서 움직인다
 */
import { useMounted } from './Motion';

export function GoalGauge({ value, empty, height = 6 }: { value: number; empty?: boolean; height?: number }) {
  const v = Math.max(0, Math.min(1, value));
  // 처음엔 0에서 서서히 차오르고, 값이 바뀌면 그 자리에서 이어서 움직인다 (styles.css .gauge-fill 전환)
  const on = useMounted();
  return (
    <div className={`gauge-track w-full overflow-hidden rounded-full ${empty ? 'gauge-empty' : ''}`} style={{ height }}>
      {/* 0일 때도 막대를 두어야 0 → 값으로 바뀔 때 전환이 보인다 */}
      {!empty && <div className="gauge-fill h-full rounded-full" style={{ width: `${on ? v * 100 : 0}%` }} />}
    </div>
  );
}
