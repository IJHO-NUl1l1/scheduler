import { useId } from 'react';
import { baubleSvg, hollySvg, ornamentSvg, type BaubleStyle } from '@shared/ornament';

/**
 * 크리스마스 장식 컴포넌트. 모양은 shared/ornament.ts, 크기(size = 표시 너비 px)는 넣는 곳에서 정한다.
 * - <Holly size={40} />: 호랑가시 잎 + 열매
 * - <Bauble size={20} color="green" glow="gold" design={3} />: 트리 장식용 구
 *   color 바탕 red | green, glow 무늬 빛깔 silver | gold, design 무늬 번호 1~BAUBLE_DESIGNS (기본 red · silver · 1)
 * - <Ornament size={24} ... />: 호랑가시 밑에 구가 매달린 모양 (구 옵션 같음)
 * 그라데이션 이름은 컴포넌트마다 따로 만들어서 한 화면에 여러 개 놓아도 된다.
 */
type Props = { size: number; className?: string };

function Svg({ html, className = '' }: { html: string; className?: string }) {
  return <span aria-hidden className={`pointer-events-none inline-block leading-none ${className}`} dangerouslySetInnerHTML={{ __html: html }} />;
}

function useSvgId(): string {
  return `o${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
}

export function Holly({ size, className }: Props) {
  const id = useSvgId();
  return <Svg html={hollySvg({ size, id })} className={className} />;
}

export function Bauble({ size, className, ...style }: Props & BaubleStyle) {
  const id = useSvgId();
  return <Svg html={baubleSvg({ size, id, ...style })} className={className} />;
}

export function Ornament({ size, className, ...style }: Props & BaubleStyle) {
  const id = useSvgId();
  return <Svg html={ornamentSvg({ size, id, ...style })} className={className} />;
}
