/**
 * 크리스마스 오너먼트 장식 (SVG 문자열). main(알림 창 HTML)과 renderer(components/Ornament.tsx)가 같이 쓴다.
 * 여기서는 모양만 정한다. 크기는 넣는 곳에서 size(표시 너비, px)로 준다. 높이는 비율대로.
 *
 * - hollySvg: 호랑가시 잎 세 장(가시 있는 가장자리) + 빨간 열매 세 개
 * - baubleSvg: 트리 장식용 구. 옵션: color 바탕(red | green), glow 무늬 빛깔(silver | gold),
 *   design 무늬 번호(1~BAUBLE_DESIGNS). 무늬는 가루를 찍은 것처럼 점으로 그리고 은은하게 빛난다
 * - ornamentSvg: 둘을 합친 것 (호랑가시 열매 밑에 구가 매달린 모양)
 *
 * id: 그라데이션 이름 앞부분. 한 화면에 여러 개를 놓으면 서로 다르게 준다.
 */

export type BaubleColor = 'red' | 'green';

export interface OrnamentOpts {
  /** 표시 너비(px) */
  size: number;
  id?: string;
  className?: string;
}

/** 모양별 viewBox 크기 (너비:높이 비율) */
export const HOLLY_BOX = { width: 100, height: 62 } as const;
export const BAUBLE_BOX = { width: 40, height: 46 } as const;
export const ORNAMENT_BOX = { width: 60, height: 65 } as const;

const BAUBLE_TONES: Record<BaubleColor, [light: string, dark: string]> = {
  red: ['#ef5a5f', '#8e1a22'],
  green: ['#55b07a', '#14502e'],
};

function svgOpen(box: { width: number; height: number }, o: OrnamentOpts): string {
  const h = Math.round((o.size * box.height) / box.width);
  return `<svg${o.className ? ` class="${o.className}"` : ''} width="${o.size}" height="${h}" viewBox="0 0 ${box.width} ${box.height}" aria-hidden="true">`;
}

const f = (n: number) => Math.round(n * 100) / 100;

/** 가시 있는 잎 하나: (0,0)이 잎자루, (len,0)이 끝. 가장자리는 오목한 곡선이 가시 끝에서 만난다 */
function leafPath(len: number, half: number, spikes: number): string {
  const w = (t: number) => half * Math.pow(Math.sin(Math.PI * t), 0.7);
  const step = 1 / (spikes + 1);
  let d = 'M0 0';
  for (let k = 1; k <= spikes; k++) {
    const t = k * step;
    const tm = t - step / 2;
    d += ` Q${f(tm * len)} ${f(-w(tm) * 0.5)} ${f(t * len)} ${f(-w(t) * 1.1)}`;
  }
  d += ` Q${f((1 - step / 2) * len)} ${f(-w(1 - step / 2) * 0.5)} ${len} 0`;
  for (let k = spikes; k >= 1; k--) {
    const t = k * step;
    const tm = t + step / 2;
    d += ` Q${f(tm * len)} ${f(w(tm) * 0.5)} ${f(t * len)} ${f(w(t) * 1.1)}`;
  }
  d += ` Q${f((step / 2) * len)} ${f(w(step / 2) * 0.5)} 0 0Z`;
  return d;
}

function leaf(x: number, y: number, rot: number, len: number, half: number, spikes: number, fill: string): string {
  return `<g transform="translate(${x} ${y}) rotate(${rot})">
    <path d="${leafPath(len, half, spikes)}" fill="${fill}" stroke="#173a29" stroke-width=".7" stroke-linejoin="round"/>
    <path d="M1 0 L${f(len * 0.9)} 0" stroke="#7fb293" stroke-width="1" stroke-linecap="round" opacity=".45"/>
  </g>`;
}

function berry(id: string, cx: number, cy: number, r: number): string {
  return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="url(#${id}-b)"/>
    <ellipse cx="${f(cx - r * 0.35)}" cy="${f(cy - r * 0.4)}" rx="${f(r * 0.32)}" ry="${f(r * 0.22)}" fill="#fff" opacity=".55"/>`;
}

/** 호랑가시 내용 (viewBox 100×62 기준) */
function hollyBody(id: string): string {
  return `<defs>
    <linearGradient id="${id}-l" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3f7f5b"/><stop offset="1" stop-color="#22503a"/></linearGradient>
    <linearGradient id="${id}-d" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#336d4d"/><stop offset="1" stop-color="#1b4130"/></linearGradient>
    <radialGradient id="${id}-b" cx="38%" cy="32%" r="70%"><stop offset="0" stop-color="#f4575f"/><stop offset="1" stop-color="#a3141e"/></radialGradient>
  </defs>
  ${leaf(52, 36, -64, 32, 12.5, 3, `url(#${id}-d)`)}
  ${leaf(50, 39, 194, 47, 17, 5, `url(#${id}-l)`)}
  ${leaf(50, 39, -10, 47, 17, 5, `url(#${id}-l)`)}
  ${berry(id, 44, 44, 7)}${berry(id, 57.5, 45, 7)}${berry(id, 50.5, 54, 7.5)}`;
}

/** 구 겉면 무늬 빛깔 */
export type BaubleGlow = 'silver' | 'gold';

/** 구 옵션: 바탕색 · 무늬 빛깔 · 디자인 번호(1~BAUBLE_DESIGNS) */
export interface BaubleStyle {
  color?: BaubleColor;
  glow?: BaubleGlow;
  design?: number;
}

const GLOW_TONES: Record<BaubleGlow, { main: string; light: string; cap: string; capDark: string }> = {
  silver: { main: '#e9edf3', light: '#ffffff', cap: '#c9ced6', capDark: '#8d939c' },
  gold: { main: '#f2cd6b', light: '#fff1bf', cap: '#e0b54e', capDark: '#9c7420' },
};

const CX = 20;
const CY = 26;
const R = 19;

/** 가로 한 줄 (공 바깥은 잘라 낸다) */
const hline = (y: number) => `M0 ${y} H40`;
/** 지그재그: y 가운데, amp 높이, p 한 번 오르내리는 폭 */
function zigzag(y: number, amp: number, p: number, phase = 0): string {
  let d = `M${-p + phase} ${y + amp}`;
  for (let x = -p + phase, up = true; x <= 40 + p; x += p / 2, up = !up) d += ` L${f(x + p / 2)} ${f(up ? y - amp : y + amp)}`;
  return d;
}
/** 물결 */
function wave(y: number, amp: number, p: number): string {
  let d = `M${-p} ${y} q${f(p / 4)} ${-amp * 2} ${f(p / 2)} 0`;
  for (let x = -p / 2; x <= 40 + p; x += p / 2) d += ` t${f(p / 2)} 0`;
  return d;
}
/** 공 안에서 y 줄의 반폭 */
const halfAt = (y: number) => Math.sqrt(Math.max(0, R * R - (y - CY) * (y - CY)));
/** y 줄에 간격 gap으로 고르게 놓을 x 자리 (가장자리 여백 edge, 가운데에서 offset만큼 밀기) */
function spots(y: number, gap: number, edge = 2.5, offset = 0): number[] {
  const h = halfAt(y) - edge;
  const out: number[] = [];
  for (let x = CX + offset - Math.floor((h + offset) / gap) * gap; x <= CX + h; x += gap) if (x >= CX - h) out.push(f(x));
  return out;
}
const tri = (x: number, y: number, w: number, h: number, up: boolean) =>
  up ? `M${f(x - w / 2)} ${f(y + h / 2)} L${x} ${f(y - h / 2)} L${f(x + w / 2)} ${f(y + h / 2)}Z` : `M${f(x - w / 2)} ${f(y - h / 2)} L${x} ${f(y + h / 2)} L${f(x + w / 2)} ${f(y - h / 2)}Z`;
const diamond = (x: number, y: number, w: number, h: number) => `M${x} ${f(y - h / 2)} L${f(x + w / 2)} ${y} L${x} ${f(y + h / 2)} L${f(x - w / 2)} ${y}Z`;
const dot = (x: number, y: number, r: number) => `M${f(x - r)} ${y} a${r} ${r} 0 1 0 ${f(r * 2)} 0 a${r} ${r} 0 1 0 ${f(-r * 2)} 0Z`;
/** 네 갈래 반짝이 별 */
const sparkle = (x: number, y: number, s: number) =>
  `M${x} ${f(y - s)} Q${f(x + s * 0.18)} ${f(y - s * 0.18)} ${f(x + s)} ${y} Q${f(x + s * 0.18)} ${f(y + s * 0.18)} ${x} ${f(y + s)} Q${f(x - s * 0.18)} ${f(y + s * 0.18)} ${f(x - s)} ${y} Q${f(x - s * 0.18)} ${f(y - s * 0.18)} ${x} ${f(y - s)}Z`;
/** 눈송이: 여섯 갈래 선 + 갈래마다 작은 가지 */
function snowflake(x: number, y: number, s: number): string {
  let d = '';
  for (let k = 0; k < 6; k++) {
    const a = (Math.PI / 3) * k;
    d += `M${x} ${y} L${f(x + Math.cos(a) * s)} ${f(y + Math.sin(a) * s)} `;
    const mx = x + Math.cos(a) * s * 0.6;
    const my = y + Math.sin(a) * s * 0.6;
    for (const b of [a + 0.7, a - 0.7]) d += `M${f(mx)} ${f(my)} L${f(mx + Math.cos(b) * s * 0.3)} ${f(my + Math.sin(b) * s * 0.3)} `;
  }
  return d;
}
/** X 격자 띠 */
function lattice(y1: number, y2: number, p: number): string {
  let d = '';
  for (let x = -p; x <= 40 + p; x += p) d += `M${x} ${y1} L${x + p} ${y2} M${x + p} ${y1} L${x} ${y2} `;
  return d;
}

/** 디자인별 무늬. lines = 가루 점으로 찍는 선, fills = 가루 점으로 채운 모양, solid = 작아서 꽉 채우는 모양 */
type Motif = { lines: string[]; fills?: string[]; solid?: string[] };
const DESIGNS: (() => Motif)[] = [
  // 1. 두 줄 사이 지그재그 + 점 줄
  () => ({ lines: [hline(16.5), hline(19), zigzag(24.5, 2.6, 5), hline(30), hline(32.5)], solid: spots(36, 3.4, 4).map((x) => dot(x, 36, 0.6)) }),
  // 2. 줄무늬 + 아래·위 삼각형 줄
  () => ({ lines: [hline(14.5), hline(17), hline(27.5), hline(35), hline(37.5)], fills: [...spots(21.5, 4.2).map((x) => tri(x, 21.5, 3.4, 3.6, false)), ...spots(31, 4.2, 2.5, 2.1).map((x) => tri(x, 31, 3.4, 3.6, true))] }),
  // 3. 마름모 두 줄 사이 지그재그
  () => ({ lines: [zigzag(25, 3.4, 7)], fills: [...spots(16, 6, 3).map((x) => diamond(x, 16, 2.8, 4.2)), ...spots(34, 6, 3, 3).map((x) => diamond(x, 34, 2.8, 4.2))] }),
  // 4. 물결 사이 눈송이
  () => ({ lines: [wave(17, 1.3, 5), wave(34, 1.3, 5), ...spots(25.5, 7.5, 4).map((x) => snowflake(x, 25.5, 2.9))] }),
  // 5. 반짝이 별 띠
  () => ({ lines: [hline(19), hline(33)], solid: [...spots(26, 5.5, 3).map((x) => sparkle(x, 26, 2.6)), ...spots(21.8, 2.75, 3).map((x) => dot(x, 21.8, 0.55)), ...spots(30.2, 2.75, 3).map((x) => dot(x, 30.2, 0.55))] }),
  // 6. X 격자 띠
  () => ({ lines: [hline(15.5), hline(18), lattice(20, 32, 5), hline(34), hline(36.5)] }),
  // 7. 위아래 엇갈린 삼각형 + 작은 별
  () => ({ lines: [hline(18), hline(33)], fills: spots(25.5, 4.8).map((x, i) => tri(x, 25.5, 4, 4.4, i % 2 === 0)), solid: [...spots(14.5, 6, 3).map((x) => sparkle(x, 14.5, 1.5)), ...spots(37, 6, 4, 3).map((x) => sparkle(x, 37, 1.5))] }),
  // 8. 겹 지그재그 + 반원 레이스
  () => ({ lines: [zigzag(19, 2, 4), zigzag(25, 2, 4, 2), `M-2 31 ${Array.from({ length: 12 }, () => 'a1.75 1.75 0 0 0 3.5 0').join(' ')}`], solid: spots(34.2, 3.5, 4).map((x) => dot(x, 34.2, 0.6)) }),
];

/** 디자인 개수 */
export const BAUBLE_DESIGNS = DESIGNS.length;

/** 공 안에 흩뿌린 반짝이 가루 (디자인마다 늘 같은 자리) */
function dust(seed: number, n: number): { x: number; y: number; r: number; o: number }[] {
  let s = seed * 7919;
  const rnd = () => (s = (s * 9301 + 49297) % 233280) / 233280;
  const out: { x: number; y: number; r: number; o: number }[] = [];
  while (out.length < n) {
    const x = CX - R + rnd() * R * 2;
    const y = CY - R + rnd() * R * 2;
    if ((x - CX) ** 2 + (y - CY) ** 2 > (R - 1.5) ** 2) continue;
    out.push({ x: f(x), y: f(y), r: f(0.2 + rnd() * 0.35), o: f(0.25 + rnd() * 0.55) });
  }
  return out;
}

/** 구 내용 (viewBox 40×46 기준) */
function baubleBody(id: string, style: BaubleStyle): string {
  const [light, dark] = BAUBLE_TONES[style.color ?? 'red'];
  const g = GLOW_TONES[style.glow ?? 'silver'];
  const n = Math.min(BAUBLE_DESIGNS, Math.max(1, Math.round(style.design ?? 1)));
  const m = DESIGNS[n - 1]!();
  const paths = (list: string[] | undefined) => (list ?? []).map((d) => `<path d="${d}"/>`).join('');
  const specks = dust(n, 26)
    .map((p) => `<circle cx="${p.x}" cy="${p.y}" r="${p.r}" opacity="${p.o}"/>`)
    .join('');
  return `<defs>
    <radialGradient id="${id}-g" cx="35%" cy="30%" r="75%"><stop offset="0" stop-color="${light}"/><stop offset="1" stop-color="${dark}"/></radialGradient>
    <clipPath id="${id}-c"><circle cx="${CX}" cy="${CY}" r="${R - 0.3}"/></clipPath>
    <pattern id="${id}-p" width="1.3" height="1.3" patternUnits="userSpaceOnUse"><circle cx=".65" cy=".65" r=".42" fill="${g.main}"/></pattern>
    <filter id="${id}-f" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation=".7" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
  </defs>
  <circle cx="${CX}" cy="2.6" r="1.8" fill="none" stroke="${g.cap}" stroke-width="1"/>
  <circle cx="${CX}" cy="${CY}" r="${R}" fill="url(#${id}-g)"/>
  <g clip-path="url(#${id}-c)">
    <g filter="url(#${id}-f)">
      <g fill="none" stroke="${g.main}" stroke-width="1.05" stroke-linecap="round" stroke-linejoin="round" stroke-dasharray="0 1.7">${paths(m.lines)}</g>
      <g fill="url(#${id}-p)">${paths(m.fills)}</g>
      <g fill="${g.main}">${paths(m.solid)}</g>
    </g>
    <g fill="${g.light}">${specks}</g>
    <ellipse cx="${CX - 6}" cy="${CY - 8}" rx="7" ry="4.5" fill="#fff" opacity=".1" transform="rotate(-30 ${CX - 6} ${CY - 8})"/>
    <path d="M${f(CX - R * 0.62)} ${f(CY - R * 0.42)} a${f(R * 0.75)} ${f(R * 0.75)} 0 0 1 ${f(R * 0.48)} -${f(R * 0.36)}" fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round" opacity=".4"/>
  </g>
  <rect x="16.4" y="4.2" width="7.2" height="4.4" rx="1.1" fill="${g.cap}"/>
  <rect x="16.4" y="6.6" width="7.2" height=".8" fill="${g.capDark}"/>`;
}

/** 호랑가시 잎 세 장 + 열매 세 개 */
export function hollySvg(o: OrnamentOpts): string {
  return `${svgOpen(HOLLY_BOX, o)}${hollyBody(o.id ?? 'holly')}</svg>`;
}

/** 트리 장식용 구. 기본: 빨강 · 은색 · 1번 */
export function baubleSvg(o: OrnamentOpts & BaubleStyle): string {
  return `${svgOpen(BAUBLE_BOX, o)}${baubleBody(o.id ?? 'bauble', o)}</svg>`;
}

/** 호랑가시 열매 밑에 구가 매달린 모양 */
export function ornamentSvg(o: OrnamentOpts & BaubleStyle): string {
  const id = o.id ?? 'orn';
  return `${svgOpen(ORNAMENT_BOX, o)}
  <svg x="16" y="32" width="28" height="32.2" viewBox="0 0 ${BAUBLE_BOX.width} ${BAUBLE_BOX.height}">${baubleBody(`${id}-u`, o)}</svg>
  <svg x="0" y="0" width="60" height="37.2" viewBox="0 0 ${HOLLY_BOX.width} ${HOLLY_BOX.height}">${hollyBody(`${id}-h`)}</svg>
</svg>`;
}
