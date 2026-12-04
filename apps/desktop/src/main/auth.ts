import { createServer, type Server } from 'node:http';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { AuthState } from '../shared/api';

// 공개 키라서 앱에 들어가도 된다. 데이터는 RLS가 막는다
const SUPABASE_URL = 'https://ohbrjwbdhcjpmdfckhvt.supabase.co';
const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_k9OE7qkYPgojWsGxtdvB8Q_5hOXY6Kl';

// Supabase의 Redirect URLs에 등록한 주소와 같아야 한다
const PORT = 53682;
const REDIRECT = `http://127.0.0.1:${PORT}/callback`;
const SIGN_IN_TIMEOUT = 5 * 60_000;
// 서버가 바뀌면 예전 서버의 로그인 정보를 쓰지 않는다
const SESSION_KEY = new URL(SUPABASE_URL).hostname;

/** 토큰 보관소. 실제 앱은 암호화 파일(token-store.ts) */
export interface TokenStore {
  load(): Promise<string | null>;
  save(text: string): Promise<void>;
}

export interface AuthDeps {
  store: TokenStore;
  openUrl(url: string): Promise<unknown>;
  onChange(state: AuthState): void;
  fetch?: typeof fetch;
}

/** Google 로그인과 세션. 토큰은 main에만 두고 화면에는 AuthState만 보낸다 */
export class AuthService {
  readonly client: SupabaseClient;
  private data: Record<string, string> = {};
  private readonly ready: Promise<void>;
  private saving: Promise<void> = Promise.resolve();
  private cancelSignIn: (() => void) | null = null;

  constructor(private readonly deps: AuthDeps) {
    this.ready = this.load();
    this.client = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
      auth: {
        flowType: 'pkce',
        detectSessionInUrl: false,
        storageKey: SESSION_KEY,
        storage: {
          getItem: async (key) => {
            await this.ready;
            return this.data[key] ?? null;
          },
          setItem: async (key, value) => {
            await this.ready;
            this.data[key] = value;
            await this.save();
          },
          removeItem: async (key) => {
            await this.ready;
            delete this.data[key];
            await this.save();
          },
        },
      },
      ...(deps.fetch ? { global: { fetch: deps.fetch } } : {}),
    });
    this.client.auth.onAuthStateChange(() => void this.state().then(deps.onChange));
  }

  /** 저장된 세션 기준이라 오프라인이어도 로그인 상태로 나온다 */
  async user(): Promise<{ id: string; email?: string } | null> {
    await this.ready;
    try {
      return (JSON.parse(this.data[SESSION_KEY] ?? 'null') as { user?: { id: string; email?: string } } | null)?.user ?? null;
    } catch {
      return null;
    }
  }

  async state(): Promise<AuthState> {
    return { email: (await this.user())?.email ?? null };
  }

  /** 기본 브라우저로 로그인한다. 다시 누르면 기다리던 로그인은 취소하고 새로 연다 */
  async signIn(): Promise<AuthState> {
    this.cancelSignIn?.();
    const cb = await this.waitForCode();
    try {
      const { data, error } = await this.client.auth.signInWithOAuth({
        provider: 'google',
        options: { redirectTo: REDIRECT, skipBrowserRedirect: true, queryParams: { prompt: 'select_account' } },
      });
      if (error) throw error;
      await this.deps.openUrl(data.url);
      const code = await cb.code;
      if (code) {
        const r = await this.client.auth.exchangeCodeForSession(code);
        if (r.error) throw new Error(`로그인하지 못했어요: ${r.error.message}`);
      }
      return await this.state();
    } finally {
      cb.close();
    }
  }

  /** 이 기기에서만 로그아웃. 볼트 파일은 그대로 둔다 */
  async signOut(): Promise<AuthState> {
    const { error } = await this.client.auth.signOut({ scope: 'local' });
    if (error) throw new Error(`로그아웃하지 못했어요: ${error.message}`);
    return this.state();
  }

  /** 회원 탈퇴: 서버의 계정과 데이터를 모두 지우고 이 기기에서 로그아웃한다 */
  async deleteAccount(): Promise<AuthState> {
    const { error } = await this.client.rpc('delete_account');
    if (error) throw new Error(`탈퇴하지 못했어요: ${error.message}`);
    await this.client.auth.signOut({ scope: 'local' });
    delete this.data[SESSION_KEY];
    await this.save();
    return this.state();
  }

  dispose(): void {
    this.cancelSignIn?.();
    void this.client.auth.stopAutoRefresh();
  }

  /** 브라우저가 돌아올 임시 서버를 연다. 취소하면 code가 null */
  private async waitForCode(): Promise<{ code: Promise<string | null>; close: () => void }> {
    let resolve!: (code: string | null) => void;
    let reject!: (e: Error) => void;
    const code = new Promise<string | null>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    code.catch(() => {}); // 기다리기 전에 실패해도 처리되지 않은 오류로 남지 않게

    const server: Server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', REDIRECT);
      const got = url.searchParams.get('code');
      const failed = url.searchParams.get('error_description') ?? url.searchParams.get('error');
      if (url.pathname !== '/callback' || (!got && !failed)) {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', Connection: 'close' });
      res.end(page(got ? '브라우저에서 할 일은 끝났어요. 이 탭을 닫고 Scheduler로 돌아가세요.' : '로그인하지 못했어요. Scheduler에서 다시 시도해 주세요.'));
      if (got) resolve(got);
      else reject(new Error(`로그인하지 못했어요: ${failed}`));
    });
    await new Promise<void>((ok, fail) => {
      server.once('error', () => fail(new Error(`로그인에 쓰는 포트(${PORT})를 다른 프로그램이 쓰고 있어요`)));
      server.listen(PORT, '127.0.0.1', ok);
    });

    const timer = setTimeout(() => reject(new Error('로그인 시간이 지났어요. 다시 시도해 주세요')), SIGN_IN_TIMEOUT);
    const close = () => {
      clearTimeout(timer);
      server.close();
      if (this.cancelSignIn === cancel) this.cancelSignIn = null;
    };
    const cancel = () => {
      resolve(null);
      close();
    };
    this.cancelSignIn = cancel;
    return { code, close };
  }

  private async load(): Promise<void> {
    try {
      this.data = JSON.parse((await this.deps.store.load()) ?? '{}') as Record<string, string>;
    } catch {
      this.data = {}; // 읽을 수 없으면 로그아웃 상태로 시작
    }
  }

  /** 순서대로 저장해서 예전 토큰이 새 토큰을 덮지 않게 한다 */
  private save(): Promise<void> {
    this.saving = this.saving
      .then(() => this.deps.store.save(JSON.stringify(this.data)))
      .catch((e: unknown) => console.error('[auth] 토큰 저장 실패', e));
    return this.saving;
  }
}

const page = (text: string) =>
  `<!doctype html><html lang="ko"><meta charset="utf-8"><title>Scheduler</title><body style="font:16px system-ui;display:grid;place-items:center;height:90vh;margin:0"><p>${text}</p></body></html>`;
