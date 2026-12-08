import { BrowserWindow, screen } from 'electron';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import pretendardFile from 'pretendard/dist/web/variable/woff2/PretendardVariable.woff2?asset';
import gowunKoFile from '@fontsource/gowun-batang/files/gowun-batang-korean-400-normal.woff2?asset';
import gowunLatinFile from '@fontsource/gowun-batang/files/gowun-batang-latin-400-normal.woff2?asset';
import { dataDir, loadSettings } from './settings';
import { NATIVE_THEMES, fontOf, type ThemeId } from '../shared/themes';

/**
 * 시간 알림 팝업. OS 기본 알림 대신 앱과 같은 디자인의 작은 창을 화면 오른쪽 아래에 띄운다.
 * 포커스를 뺏지 않고, 마우스를 올리면 닫히지 않으며, 여러 개면 위로 쌓인다.
 *
 * 빨리 뜨게: 창을 만들고 페이지를 읽는 데 0.5~1초가 걸려서, 빈 알림 창을 하나 미리 만들어 둔다.
 * 알림이 오면 그 창에 내용만 넣고 바로 보여 준 뒤, 다음 알림용 창을 다시 만들어 둔다.
 * 테마·글꼴이 바뀌었으면 미리 만든 창을 버리고 새로 만든다.
 * 글꼴 파일은 ?asset으로 설치본에 넣는다 (설치본에는 node_modules가 없다).
 */

export type NotifyTone = 'soon' | 'now' | 'end' | 'review';

export interface NotifyInput {
  tone: NotifyTone;
  /** 위 작은 글씨 (예: 10분 뒤 시작) */
  label: string;
  /** 큰 글씨 (항목 이름) */
  title: string;
  /** 시간 등 보조 정보 */
  sub?: string;
}

const W = 360;
const H = 112;
const GAP = 10;
const MARGIN = 16;
const LIFETIME_MS = 15_000;

const url = (p: string) => pathToFileURL(p).href;

/** 고른 글꼴 + 한글이 없는 글자를 위한 Pretendard */
function fontFaces(): string {
  const pre = `@font-face{font-family:'Pretendard Variable';src:url('${url(pretendardFile)}') format('woff2');font-weight:100 900;}`;
  // 같은 이름의 글꼴을 글자 범위로 나눈다: 라틴은 라틴 파일, 나머지는 한글 파일
  const gowun =
    `@font-face{font-family:'Gowun Batang';src:url('${url(gowunKoFile)}') format('woff2');font-weight:400;}` +
    `@font-face{font-family:'Gowun Batang';src:url('${url(gowunLatinFile)}') format('woff2');font-weight:400;unicode-range:U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD;}`;
  return pre + gowun;
}

/** 크리스마스 알림 장식: 오른쪽 위 호랑가시 가지와 금빛 별, 내리는 눈 */
const XMAS_DECOR = `<svg class="deco" width="74" height="46" viewBox="0 0 74 46" aria-hidden="true">
  <path d="M74 2 C 58 6, 46 14, 38 30" fill="none" stroke="#5a7a4e" stroke-width="1.4" stroke-linecap="round"/>
  <g fill="#2f6b45"><ellipse cx="60" cy="8" rx="7" ry="2.6" transform="rotate(-25 60 8)"/><ellipse cx="50" cy="15" rx="6.5" ry="2.4" transform="rotate(-45 50 15)"/><ellipse cx="66" cy="13" rx="6" ry="2.2" transform="rotate(15 66 13)"/><ellipse cx="43" cy="23" rx="6" ry="2.2" transform="rotate(-60 43 23)"/></g>
  <circle cx="38" cy="33" r="4.2" fill="#d6393f"/><circle cx="36.6" cy="31.6" r="1.2" fill="#fff" opacity=".55"/>
  <path d="M56 22 l1.6 3.4 3.7 .5 -2.7 2.6 .7 3.7 -3.3 -1.8 -3.3 1.8 .7 -3.7 -2.7 -2.6 3.7 -.5z" fill="#e9c46a"/>
</svg>
<i class="sn" style="left:18%;animation-delay:-1s"></i><i class="sn" style="left:42%;animation-delay:-4s;animation-duration:7s"></i><i class="sn" style="left:63%;animation-delay:-2.5s"></i><i class="sn" style="left:84%;animation-delay:-5.5s;animation-duration:8s"></i>`;

function shellHtml(theme: ThemeId): string {
  const st = loadSettings();
  const t = NATIVE_THEMES[theme] ?? NATIVE_THEMES.default;
  const f = fontOf(st.font);
  const xmas = theme === 'christmas';
  const tones = Object.entries(t.tones)
    .map(([k, c]) => `.card[data-tone="${k}"]{--tone:${c}}`)
    .join('');
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><style>
${fontFaces()}
*{box-sizing:border-box;margin:0}
html,body{background:transparent;overflow:hidden;height:100%}
body{font-family:${f.family};color:${t.ink};padding:6px;-webkit-user-select:none;user-select:none}
${tones}
.card{position:relative;height:100%;display:none;gap:12px;align-items:stretch;padding:14px 14px 14px 16px;border-radius:14px;
  background:${t.card};border:1px solid ${t.cardLine};box-shadow:0 10px 30px rgba(0,0,0,.55);cursor:pointer;overflow:hidden}
.card.on{display:flex;animation:in .22s cubic-bezier(.2,.8,.2,1)}
.card:hover{border-color:${t.faint}}
.bar{width:3px;border-radius:3px;background:var(--tone);flex:none}
.body{position:relative;z-index:1;flex:1;min-width:0;display:flex;flex-direction:column;justify-content:center;gap:3px}
.label{font-size:11.5px;font-weight:600;color:var(--tone);letter-spacing:.01em}
.title{font-size:15px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sub{font-size:12px;color:${t.muted};font-variant-numeric:tabular-nums}
.sub:empty{display:none}
.app{font-size:10.5px;color:${t.faint};margin-left:6px;font-weight:500}
.x{position:absolute;z-index:2;top:8px;right:8px;width:22px;height:22px;border-radius:6px;border:0;background:transparent;color:${t.faint};
  display:flex;align-items:center;justify-content:center;cursor:pointer}
.x:hover{background:${t.cardHover};color:${t.ink}}
.life{position:absolute;left:0;bottom:0;height:2px;background:var(--tone);opacity:.5;width:100%;transform-origin:left}
.card.on .life{animation:life ${LIFETIME_MS}ms linear forwards}
.card:hover .life{animation-play-state:paused}
@keyframes in{from{opacity:0;transform:translateY(10px) scale(.98)}to{opacity:1;transform:none}}
@keyframes life{to{transform:scaleX(0)}}
${
  xmas
    ? `/* 크리스마스: 짙은 초록 위 은은한 금빛 테두리, 사탕 줄무늬 막대, 오른쪽 위 호랑가시 가지와 내리는 눈 */
.card{background:radial-gradient(120% 140% at 100% 0%,#1a3526 0%,${t.card} 55%);border-color:#3b5a3c;
  box-shadow:0 10px 30px rgba(0,0,0,.6),inset 0 0 0 1px rgba(233,196,106,.08)}
.card:hover{border-color:#6d6a3e}
.bar{width:4px;background:repeating-linear-gradient(-45deg,var(--tone) 0 5px,#f6f0e1 5px 8px)}
.card[data-tone="soon"] .bar,.card[data-tone="review"] .bar{background:linear-gradient(180deg,#f3dc95,var(--tone))}
.title{font-weight:400;font-size:15.5px}
.label{font-weight:500}
.deco{position:absolute;top:0;right:26px;pointer-events:none;opacity:.9}
.sn{position:absolute;top:-6px;width:3px;height:3px;border-radius:50%;background:#fff;opacity:0;pointer-events:none;animation:snow 6s linear infinite}
@keyframes snow{0%{transform:translateY(0);opacity:0}15%{opacity:.55}100%{transform:translate(-10px,118px);opacity:0}}`
    : ''
}
</style></head><body>
<div class="card" id="card">
  ${xmas ? XMAS_DECOR : ''}
  <div class="bar"></div>
  <div class="body">
    <div class="label"><span id="label"></span><span class="app">· Scheduler</span></div>
    <div class="title" id="title"></div>
    <div class="sub" id="sub"></div>
  </div>
  <button class="x" id="x" aria-label="닫기"><svg width="12" height="12" viewBox="0 0 12 12"><path d="M2 2l8 8M10 2l-8 8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg></button>
  <div class="life" id="life"></div>
</div>
<script>
  const go = (a) => { location.href = 'notify://' + a; };
  const card = document.getElementById('card');
  document.getElementById('x').addEventListener('click', (e) => { e.stopPropagation(); go('close'); });
  card.addEventListener('click', () => go('open'));
  document.getElementById('life').addEventListener('animationend', () => go('close'));
  // main이 내용을 넣는다. 보이게 하는 순간 등장·수명 애니메이션이 시작된다
  window.render = (n) => {
    card.dataset.tone = n.tone;
    document.getElementById('label').textContent = n.label;
    document.getElementById('title').textContent = n.title;
    document.getElementById('sub').textContent = n.sub || '';
    card.classList.add('on');
  };
</script>
</body></html>`;
}

interface Spare {
  win: BrowserWindow;
  key: string;
  ready: Promise<void>;
}

export class Notifier {
  private open: BrowserWindow[] = [];
  private spare: Spare | null = null;
  private spareTimer: NodeJS.Timeout | null = null;
  private seq = 0;

  constructor(private readonly onOpen: () => void) {}

  /** 테마·글꼴이 같으면 미리 만든 창을 그대로 쓴다 */
  private key(): string {
    const s = loadSettings();
    return `${s.theme}|${s.font}`;
  }

  /** 다음 알림용 빈 창을 미리 만든다 */
  warm(): void {
    if (this.spare && this.spare.key === this.key()) return;
    this.spare?.win.destroy();
    this.spare = this.create();
  }

  private create(): Spare {
    const s = loadSettings();
    // 알림 HTML은 앱 데이터 폴더에 파일로 써서 연다 (로컬 글꼴 파일을 쓸 수 있게)
    const file = path.join(dataDir(), `notify-${++this.seq % 8}.html`);
    writeFileSync(file, shellHtml(s.theme), 'utf8');
    const win = new BrowserWindow({
      width: W,
      height: H,
      frame: false,
      transparent: true,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      focusable: false,
      show: false,
      hasShadow: false,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
    });
    win.setAlwaysOnTop(true, 'screen-saver');
    win.webContents.on('will-navigate', (e, u) => {
      if (!u.startsWith('notify://')) return;
      e.preventDefault();
      if (u.startsWith('notify://open')) this.onOpen();
      this.close(win);
    });
    win.on('closed', () => {
      if (this.spare?.win === win) this.spare = null;
      this.open = this.open.filter((x) => x !== win);
      this.layout();
    });
    const ready = new Promise<void>((resolve) => {
      win.webContents.once('did-finish-load', () => resolve());
      win.webContents.once('did-fail-load', () => resolve());
    });
    void win.loadFile(file);
    return { win, key: `${s.theme}|${s.font}`, ready };
  }

  show(n: NotifyInput): void {
    this.warm();
    const spare = this.spare!;
    this.spare = null;
    const w = spare.win;
    this.open.push(w);
    // 한 번에 너무 많이 쌓이지 않게
    while (this.open.length > 4) this.close(this.open[0]!);
    this.layout();
    void spare.ready.then(async () => {
      if (w.isDestroyed()) return;
      await w.webContents.executeJavaScript(`window.render(${JSON.stringify(n)})`).catch(() => {});
      // 화면 확인용 실행(SCHEDULER_SCREENSHOT)에서는 띄우지 않는다 (사용 중인 화면을 방해하지 않게)
      if (!w.isDestroyed() && !process.env['SCHEDULER_SCREENSHOT']) w.showInactive();
    });
    // 다음 알림용 창: 방금 띄운 알림이 그려지는 것과 겹치지 않게 조금 뒤에
    if (this.spareTimer) clearTimeout(this.spareTimer);
    this.spareTimer = setTimeout(() => this.warm(), 1500);
  }

  private close(w: BrowserWindow): void {
    if (!w.isDestroyed()) w.destroy();
    this.open = this.open.filter((x) => x !== w);
    this.layout();
  }

  /** 오른쪽 아래부터 위로 쌓는다. 새 알림이 맨 아래 */
  private layout(): void {
    const area = screen.getPrimaryDisplay().workArea;
    const list = [...this.open].reverse();
    list.forEach((w, i) => {
      if (w.isDestroyed()) return;
      w.setBounds({ x: area.x + area.width - W - MARGIN, y: area.y + area.height - MARGIN - H - i * (H + GAP - 12), width: W, height: H });
    });
  }

  closeAll(): void {
    for (const w of [...this.open]) this.close(w);
    if (this.spareTimer) clearTimeout(this.spareTimer);
    this.spare?.win.destroy();
    this.spare = null;
  }
}
