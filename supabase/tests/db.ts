import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

/** 실제 마이그레이션을 적용한 테스트용 Postgres */
export async function openDb(): Promise<PGlite> {
  const db = new PGlite();
  const dir = new URL('../migrations/', import.meta.url);
  await db.exec(readFileSync(new URL('./stubs.sql', import.meta.url), 'utf8'));
  for (const f of readdirSync(dir).sort()) await db.exec(readFileSync(new URL(f, dir), 'utf8'));
  return db;
}

/** 로그인한 사용자(null이면 비로그인)로 실행 */
export async function runAs<T = Record<string, unknown>>(db: PGlite, uid: string | null, sql: string, params: unknown[] = []): Promise<T[]> {
  await db.query(`select set_config('test.uid', $1, false)`, [uid ?? '']);
  await db.exec(`set role ${uid ? 'authenticated' : 'anon'}`);
  try {
    return (await db.query<T>(sql, params)).rows;
  } finally {
    await db.exec('reset role');
  }
}
