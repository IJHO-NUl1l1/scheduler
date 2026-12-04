import { afterEach, expect, it, vi } from 'vitest';
import { AuthService } from '../src/main/auth';
import type { AuthState } from '../src/shared/api';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const jwt = ['{"alg":"HS256"}', '{"sub":"u1"}', 'x'].map((p) => Buffer.from(p).toString('base64url')).join('.');

let open: AuthService[] = [];
afterEach(() => {
  open.forEach((a) => a.dispose());
  open = [];
});

/** 브라우저와 Supabase를 흉내 낸다. browser는 로그인 주소를 받아 앱으로 돌아오는 요청을 보낸다 */
function setup(browser: (callback: string) => unknown, disk: { text: string | null } = { text: null }) {
  const changes: AuthState[] = [];
  const urls: URL[] = [];
  const auth = new AuthService({
    store: { load: async () => disk.text, save: async (t) => void (disk.text = t) },
    openUrl: async (u) => {
      const url = new URL(u);
      urls.push(url);
      void browser(url.searchParams.get('redirect_to')!);
    },
    onChange: (s) => changes.push(s),
    fetch: async (input, init) => {
      const url = String(input);
      if (url.includes('/logout')) return json({ code: 'user_not_found' }, 403);
      if (url.includes('/rpc/delete_account')) return new Response(null, { status: 204 });
      const body = JSON.parse(String(init?.body)) as { auth_code: string; code_verifier: string };
      if (body.auth_code !== 'good' || !body.code_verifier) return json({ code: 'bad', msg: 'invalid code' }, 400);
      return json({
        access_token: jwt, refresh_token: 'r1', token_type: 'bearer', expires_in: 3600,
        user: { id: 'u1', email: 'me@example.com', aud: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: '' },
      });
    },
  });
  open.push(auth);
  return { auth, disk, changes, urls };
}

it('로그인하고, 다시 켜도 유지되고, 로그아웃하면 토큰이 지워진다', async () => {
  let shown = '';
  const { auth, disk, changes, urls } = setup(async (cb) => (shown = await (await fetch(`${cb}?code=good`)).text()));
  expect(await auth.state()).toEqual({ email: null });
  expect(await auth.signIn()).toEqual({ email: 'me@example.com' });
  expect(urls[0]!.searchParams.get('provider')).toBe('google');
  expect(urls[0]!.searchParams.get('code_challenge')).toBeTruthy();
  await vi.waitFor(() => expect(shown).toContain('Scheduler로 돌아가세요'));
  expect(changes.at(-1)).toEqual({ email: 'me@example.com' });

  const again = setup(() => {}, disk);
  expect(await again.auth.state()).toEqual({ email: 'me@example.com' });
  expect(await again.auth.signOut()).toEqual({ email: null });
  expect(disk.text).not.toContain('r1');
});

it('탈퇴하면 로그아웃되고 토큰이 지워진다', async () => {
  const { auth, disk } = setup((cb) => fetch(`${cb}?code=good`));
  await auth.signIn();
  expect(await auth.deleteAccount()).toEqual({ email: null });
  expect(disk.text).not.toContain('r1');
});

it('거절하거나 코드가 틀리면 오류를 알리고 로그아웃 상태로 남는다', async () => {
  const denied = setup((cb) => fetch(`${cb}?error=access_denied`));
  await expect(denied.auth.signIn()).rejects.toThrow(/access_denied/);
  const bad = setup((cb) => fetch(`${cb}?code=bad`));
  await expect(bad.auth.signIn()).rejects.toThrow(/로그인하지 못했어요/);
  expect(await bad.auth.state()).toEqual({ email: null });
});

it('다시 누르면 앞의 시도는 조용히 취소되고 새 시도로 로그인된다', async () => {
  let n = 0;
  const { auth } = setup((cb) => (++n === 2 ? fetch(`${cb}?code=good`) : undefined));
  const first = auth.signIn();
  while (n === 0) await new Promise((r) => setTimeout(r, 5));
  expect(await auth.signIn()).toEqual({ email: 'me@example.com' });
  await first;
});
