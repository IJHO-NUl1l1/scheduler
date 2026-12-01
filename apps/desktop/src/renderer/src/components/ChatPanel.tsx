import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useStore, type ChatMessage } from '../store';
import { fmtTokens } from '../lib';
import { Icon } from './ui';
import { useTheme } from '../themes';

const SUGGESTIONS = ['오늘 할 일 정리해줘', '밀린 할 일 어떻게 할지 추천해줘', '이번 주 계획 세우자', '이번 달 목표 정하자'];

/**
 * Claude 채팅 창. 모양은 테마가 CSS(styles.css "채팅 창")와 chatMark로 정한다.
 * 기본: 차분한 회색. 크리스마스: 초록 바탕 그라데이션·크랜베리 말풍선·금빛 구분선, 작은 금 트리. 움직임 없음.
 */
export function ChatPanel() {
  const { messages, busy, chatMode, setChatMode, sendChat, usage, app, setChatOpen } = useStore();
  const { chatMark: mark, chatHero, ChatRule, ChatBackdrop } = useTheme();
  const [text, setText] = useState('');
  const bottom = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // scrollIntoView가 Promise를 돌려주는 Chromium이 있어서 값을 반환하지 않는다
    void bottom.current?.scrollIntoView({ block: 'end' });
  }, [messages]);

  const claude = app?.claude;
  const submit = () => {
    if (!text.trim() || busy) return;
    void sendChat(text);
    setText('');
  };
  const maxTurns = 8;

  return (
    <aside className="chat-panel relative flex w-[360px] shrink-0 flex-col overflow-hidden border-l border-line">
      {ChatBackdrop && <ChatBackdrop />}
      <header className="relative flex items-center gap-2 px-4 pt-3 pb-2.5">
        <span className="text-[13px] font-semibold">
          Claude
        </span>
        <div className="ml-1.5 flex rounded-lg border border-line/70 p-0.5 text-[11px]">
          {(['quick', 'plan'] as const).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => setChatMode(m)}
              title={m === 'quick' ? '가벼운 요청: Sonnet, 짧게 생각' : '계획 세우기: Opus, 깊게 생각 (사용량 더 큼)'}
              className={`rounded-md px-2 py-0.5 transition-colors ${chatMode === m ? 'chat-mode-on font-medium text-ink' : 'text-muted hover:text-ink'}`}
            >
              {m === 'quick' ? 'Quick' : 'Plan'}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={() => void window.planner.chatReset()}
          className="ml-auto flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-muted hover:bg-hover hover:text-ink"
          title="대화 기록을 비우고 새로 시작 (긴 대화는 매번 다시 보내져서 사용량이 커짐)"
        >
          <Icon name="compose" size={13} />
          New chat
        </button>
        <button type="button" title="Close" aria-label="Close chat" onClick={() => setChatOpen(false)} className="-mr-1.5 rounded-md p-1 text-muted hover:bg-hover hover:text-ink">
          <Icon name="close" size={15} />
        </button>
      </header>
      {ChatRule ? (
        <div className="relative -mb-4 h-[26px]">
          <ChatRule />
        </div>
      ) : (
        <div className="chat-rule mx-4 h-px" />
      )}

      {claude && !claude.installed && (
        <Banner>
          Claude Code가 설치돼 있지 않아요. 설치한 뒤 <Btn onClick={() => void window.planner.recheckClaude().then(() => useStore.getState().init())}>다시 확인</Btn>
        </Banner>
      )}
      {claude?.installed && claude.loggedIn === false && (
        <Banner>
          Claude Code 로그인이 필요해요. <Btn onClick={() => void window.planner.openClaudeLogin()}>터미널에서 로그인</Btn> 열린 창에서 /login 후 닫으세요.
        </Banner>
      )}

      <div className="relative flex-1 space-y-4 overflow-y-auto px-4 py-4">
        {messages.length === 0 && (
          <div className="mt-6">
            {chatHero !== null && (
              <div className="mb-3">
                {chatHero ?? (
                  <span className="chat-hero flex h-11 w-11 items-center justify-center rounded-2xl">
                    <Icon name="chat" size={20} />
                  </span>
                )}
              </div>
            )}
            <p className="text-[15px] font-semibold tracking-tight">무엇을 도와드릴까요?</p>
            <p className="mt-1 text-[12px] leading-relaxed text-muted">플래너에 대해 말로 요청하세요. 단순 추가는 왼쪽 빠른 추가가 더 빠르고 사용량도 들지 않아요.</p>
            <div className="mt-4 space-y-1.5">
              {SUGGESTIONS.map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => void sendChat(s)}
                  className="chat-suggest group flex w-full items-center gap-2 rounded-lg border border-line/70 px-3 py-2 text-left text-[13px] text-muted transition-colors hover:text-ink"
                >
                  <span className="flex-1">{s}</span>
                  <Icon name="arrow" size={13} className="text-faint opacity-0 transition-opacity group-hover:opacity-100" />
                </button>
              ))}
            </div>
          </div>
        )}
        {messages.map((m) => (
          <Message key={m.id} m={m} mark={mark} />
        ))}
        <div ref={bottom} />
      </div>

      <footer className="relative px-3 pt-1 pb-3">
        <div className="chat-composer rounded-xl border px-3 pt-2 pb-1.5 transition-colors">
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submit();
              }
            }}
            rows={2}
            placeholder={busy ? '처리 중…' : '예: 금요일까지 학업계획서 일정 쪼개줘'}
            className="w-full resize-none bg-transparent text-[13px] leading-relaxed outline-none placeholder:text-faint"
          />
          <div className="flex items-center gap-1.5 text-[10.5px] text-faint">
            <span title="이 대화에서 보낸 횟수. 넘으면 새 대화로 자동 전환">
              Turns {usage?.session.turns ?? 0}/{maxTurns}
            </span>
            {usage && usage.session.lastContext > 0 && <span title="마지막 요청이 보낸 입력 토큰 (캐시 포함)">· last {fmtTokens(usage.session.lastContext)}</span>}
            {usage && <span title="오늘 앱에서 보낸 요청 수와 입력 토큰 합계">· today {usage.today.requests} req {fmtTokens(usage.today.input)}</span>}
            {busy ? (
              <button type="button" title="Stop" onClick={() => void window.planner.chatCancel()} className="ml-auto flex h-7 w-7 items-center justify-center rounded-lg bg-surface-2 text-muted hover:text-ink">
                <Icon name="stop" size={13} fill="currentColor" />
              </button>
            ) : (
              <button type="button" title="Send (Enter)" onClick={submit} disabled={!text.trim()} className="chat-send ml-auto flex h-7 w-7 items-center justify-center rounded-lg disabled:opacity-35">
                <Icon name="send" size={15} strokeWidth={2.2} />
              </button>
            )}
          </div>
        </div>
      </footer>
    </aside>
  );
}

function Banner({ children }: { children: ReactNode }) {
  return <div className="mx-3 mt-2 rounded-lg bg-warn-soft px-3 py-2 text-[12px] text-warn">{children}</div>;
}

function Btn({ children, onClick }: { children: ReactNode; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="mx-1 rounded bg-surface px-1.5 py-0.5 font-medium text-ink underline-offset-2 hover:underline">
      {children}
    </button>
  );
}

function Message({ m, mark }: { m: ChatMessage; mark?: ReactNode }) {
  if (m.role === 'notice') return <div className="text-center text-[11px] text-faint">— {m.text} —</div>;
  if (m.role === 'user') {
    return (
      <div className="flex justify-end">
        <div className="chat-user max-w-[85%] rounded-2xl rounded-br-md px-3 py-2 text-[13px] whitespace-pre-wrap">{m.text}</div>
      </div>
    );
  }
  return (
    <div className="flex gap-2">
      {/* 대화창 프로필처럼: 답 옆에 Claude 사진(테마 chatMark, 기본은 C 글자) + 이름 */}
      <span className="chat-avatar flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[12px] font-semibold">{mark ?? 'C'}</span>
      <div className="min-w-0 flex-1 space-y-1.5">
        <div className="text-[11px] font-medium text-muted">Claude</div>
        {m.tools.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {m.tools.map((t, i) => (
              <span key={i} title={t.summary} className="rounded-md border border-line/70 px-1.5 py-0.5 font-mono text-[10px] text-muted">
                {t.name}
              </span>
            ))}
          </div>
        )}
        {(m.text || m.pending) && (
          <div className="chat-bot w-fit max-w-full rounded-2xl rounded-tl-md px-3 py-2 text-[13px] leading-relaxed">{m.text ? renderMarkdown(m.text) : <span className="text-[12px] text-faint">Thinking…</span>}</div>
        )}
        {m.error && <div className="rounded-md bg-warn-soft px-2 py-1 text-[12px] text-warn">{m.error.kind === 'cancelled' ? 'Stopped' : m.error.message}</div>}
        {m.usage && (
          <div className="text-[10px] text-faint" title="입력 = 새로 보낸 것 + 캐시에 쓴 것 + 캐시에서 읽은 것. 캐시 읽기는 훨씬 가볍게 계산됨">
            {m.usage.model.replace('claude-', '')} · {m.usage.turns} turns · in {fmtTokens(m.usage.input + m.usage.cacheWrite + m.usage.cacheRead)} (cached {fmtTokens(m.usage.cacheRead)}) · out {fmtTokens(m.usage.output)} ·{' '}
            {(m.usage.ms / 1000).toFixed(1)}s{m.injectedState ? ' · context added' : ''}
          </div>
        )}
      </div>
    </div>
  );
}

/** 아주 작은 마크다운: 제목, 목록, **굵게**, `코드`. HTML을 직접 넣지 않는다 */
function renderMarkdown(text: string): ReactNode {
  const inline = (s: string, key: string): ReactNode[] =>
    s.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((part, i) => {
      if (part.startsWith('**') && part.endsWith('**')) return <b key={`${key}-${i}`}>{part.slice(2, -2)}</b>;
      if (part.startsWith('`') && part.endsWith('`')) return <code key={`${key}-${i}`} className="rounded bg-surface-2 px-1 text-[12px]">{part.slice(1, -1)}</code>;
      return part;
    });
  return text.split('\n').map((line, i) => {
    const k = String(i);
    if (/^#{1,3}\s/.test(line)) return <div key={k} className="mt-1 font-semibold">{inline(line.replace(/^#{1,3}\s/, ''), k)}</div>;
    if (/^\s*[-*]\s/.test(line)) {
      const depth = (/^\s*/.exec(line)?.[0].length ?? 0) / 2;
      return (
        <div key={k} className="flex gap-1.5" style={{ paddingLeft: depth * 12 }}>
          <span className="text-faint">•</span>
          <span>{inline(line.replace(/^\s*[-*]\s/, ''), k)}</span>
        </div>
      );
    }
    if (!line.trim()) return <div key={k} className="h-2" />;
    return <div key={k}>{inline(line, k)}</div>;
  });
}
