import { safeStorage } from 'electron';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { TokenStore } from './auth';
import { dataDir } from './settings';

/** 로그인 토큰을 OS 암호화(Windows DPAPI 등)로 저장한다. 암호화를 못 쓰면 저장하지 않는다 */
export const tokenStore: TokenStore = {
  async load() {
    try {
      return (await safeStorage.decryptStringAsync(await fs.readFile(file()))).result;
    } catch {
      return null;
    }
  },
  async save(text) {
    if (!(await safeStorage.isAsyncEncryptionAvailable())) return;
    const tmp = `${file()}.tmp`;
    await fs.writeFile(tmp, await safeStorage.encryptStringAsync(text));
    await fs.rename(tmp, file());
  },
};

const file = () => path.join(dataDir(), 'auth.bin');
