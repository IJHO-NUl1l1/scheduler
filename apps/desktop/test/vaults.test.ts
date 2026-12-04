import path from 'node:path';
import { expect, it } from 'vitest';
import { accountVault, defaultVault, ownedByOther } from '../src/main/vaults';

const base = path.resolve('/data/vaults');
const first = defaultVault(base);

it('처음 로그인하면 쓰던 폴더를 이어 쓰고, 다른 계정은 새 폴더를 쓴다', () => {
  const owners: Record<string, string> = {};
  const login = (account: string, current: string) => (owners[account] = accountVault(account, current, owners, base));
  expect(login('a@x.com', first)).toBe(first);
  const b = login('b+1@x.com', first);
  expect(b).toBe(path.join(base, 'b%2B1@x.com'));
  // 번갈아 로그인해도 각자 폴더로 돌아온다
  expect(login('a@x.com', b)).toBe(first);
  expect(login('b+1@x.com', first)).toBe(b);
  expect(login('c@x.com', b)).not.toBe(b);
  expect(ownedByOther(b, 'a@x.com', owners)).toBe(true);
  expect(ownedByOther(b, 'b+1@x.com', owners)).toBe(false);
});
