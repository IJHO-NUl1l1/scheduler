import path from 'node:path';

const same = (a: string, b: string) => path.relative(a, b) === '';

/** 로그인하기 전에 쓰는 폴더 */
export const defaultVault = (base: string) => path.join(base, 'default');

/** 다른 계정이 쓰는 폴더인지 */
export const ownedByOther = (dir: string, account: string, owners: Record<string, string>) =>
  Object.entries(owners).some(([a, d]) => a !== account && same(d, dir));

/**
 * 계정이 쓸 폴더. 쓰던 폴더가 있으면 그 폴더, 처음 로그인이면 지금 폴더를 이어서 쓴다 (로그인 전에 적은 할 일도 동기화).
 * 지금 폴더가 다른 계정의 것이면 할 일이 섞이지 않게 새 폴더를 쓴다.
 */
export function accountVault(account: string, current: string, owners: Record<string, string>, base: string): string {
  if (owners[account]) return owners[account];
  if (!ownedByOther(current, account, owners)) return current;
  return path.join(base, encodeURIComponent(account).replace('%40', '@'));
}
