import type { PGlite } from '@electric-sql/pglite';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ITEM_GROUPS, mergeRow, nextHlc, type Change, type ItemData, type Synced } from '@scheduler/core/pure';
import { openDb, runAs } from './db';

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const PC1 = '11111111-1111-4111-8111-111111111111';
const PC2 = '22222222-2222-4222-8222-222222222222';

const T0 = Date.now() - 60_000;
/** T0에서 sec초 뒤의 HLC */
const at = (sec: number, device = PC1) => `${T0 + sec * 1000}-0000-${device}`;

let db: PGlite;
const as = <T = Record<string, unknown>>(uid: string | null, sql: string, params: unknown[] = []) => runAs<T>(db, uid, sql, params);

type Push = { results: string[]; rev: number | null };
type Pull = { rows: Record<string, unknown>[]; rev: number; more: boolean };
const push = async (uid: string, changes: object[], device = PC1) =>
  (await as<{ r: Push }>(uid, 'select push_changes($1, $2::jsonb) r', [device, JSON.stringify(changes)]))[0]!.r;
const pull = async (uid: string, since = 0, max = 500) =>
  (await as<{ r: Pull }>(uid, 'select pull_changes($1, $2) r', [since, max]))[0]!.r;
const signals = async () => (await db.query<{ topic: string; payload: object }>('select topic, payload from realtime.messages')).rows;

const newItem = (id: string, sec = 0, over: object = {}) => ({
  table: 'items', id, origin: `${PC1}-${id}`,
  text: '메일 쓰기', status: ' ', kind: 'task',
  scope: 'day', scope_key: '2026-12-03', section: '할 일', sort_key: 'a0',
  clocks: { content: at(sec), status: at(sec), dates: at(sec), time: at(sec), place: at(sec) },
  ...over,
});
const edit = (id: string, clocks: object, cols: object) => ({ table: 'items', id, origin: `${PC1}-${id}`, clocks, ...cols });

beforeAll(async () => {
  db = await openDb();
}, 60_000);

beforeEach(async () => {
  await db.exec('delete from auth.users; delete from realtime.messages');
  await db.query('insert into auth.users values ($1), ($2)', [A, B]);
});

describe('push / pull', () => {
  it('올린 항목을 받고, 다음에는 바뀐 것만 받는다', async () => {
    expect((await push(A, [newItem('aaa111'), newItem('bbb222')])).results).toEqual(['ok', 'ok']);
    const first = await pull(A);
    expect(first.rows.map((r) => r['id'])).toEqual(['aaa111', 'bbb222']);
    expect(first.rows[0]).toMatchObject({ table: 'items', text: '메일 쓰기', deleted: false, source: 'desktop' });
    expect(first.rows[0]).not.toHaveProperty('user_id');

    await push(A, [edit('aaa111', { status: at(1) }, { status: 'x', done_on: '2026-12-03' })]);
    const next = await pull(A, first.rev);
    expect(next.rows).toHaveLength(1);
    expect(next.rows[0]).toMatchObject({ id: 'aaa111', status: 'x', done_on: '2026-12-03', text: '메일 쓰기' });
    expect(await pull(A, next.rev)).toEqual({ rows: [], rev: next.rev, more: false });
  });

  it('나눠 받아도 빠지는 행이 없다 (items와 day_notes 섞임)', async () => {
    await push(A, [
      newItem('aaa111'),
      { table: 'day_notes', scope: 'day', scope_key: '2026-12-03', memo: '메모', clocks: { memo: at(0) } },
      newItem('bbb222'),
    ]);
    const got: unknown[] = [];
    let since = 0;
    for (let more = true; more; ) {
      const p = await pull(A, since, 1);
      got.push(...p.rows.map((r) => r['id'] ?? r['memo']));
      ({ rev: since, more } = p);
    }
    expect(got).toEqual(['aaa111', '메모', 'bbb222']);
  });
});

describe('병합', () => {
  beforeEach(async () => void (await push(A, [newItem('aaa111')])));
  const row = async () => (await pull(A)).rows[0]!;

  it('다른 묶음은 둘 다 반영한다', async () => {
    await push(A, [edit('aaa111', { status: at(5) }, { status: 'x' })]);
    await push(A, [edit('aaa111', { dates: at(3, PC2) }, { due: '2026-12-10' })], PC2);
    expect(await row()).toMatchObject({ status: 'x', due: '2026-12-10' });
  });

  it('메모는 따로 병합하고, 메모를 모르는 예전 앱이 고쳐도 남는다', async () => {
    await push(A, [edit('aaa111', { memo: at(2) }, { memo: '풀이 링크' })]);
    await push(A, [edit('aaa111', { content: at(3, PC2) }, { text: '예전 앱이 고침' })], PC2);
    expect(await row()).toMatchObject({ text: '예전 앱이 고침', memo: '풀이 링크' });
  });

  it('같은 묶음은 늦게 도착했어도 나중에 고친 값이 남는다', async () => {
    await push(A, [edit('aaa111', { content: at(5) }, { text: '나중' })]);
    const r = await push(A, [edit('aaa111', { content: at(3, PC2) }, { text: '먼저' })], PC2);
    expect(r).toEqual({ results: ['ok'], rev: null });
    expect((await row())['text']).toBe('나중');
  });

  it('묶음에서 빠진 열은 비운다', async () => {
    await push(A, [edit('aaa111', { dates: at(1) }, { due: '2026-12-10' })]);
    await push(A, [edit('aaa111', { dates: at(2) }, {})]);
    expect((await row())['due']).toBeNull();
  });

  it('삭제가 나중이면 삭제, 수정이 나중이면 되살아난다', async () => {
    await push(A, [edit('aaa111', { deleted: at(5) }, { deleted: true })]);
    await push(A, [edit('aaa111', { content: at(3, PC2) }, { text: '삭제 전 수정' })], PC2);
    expect((await row())['deleted']).toBe(true);
    await push(A, [edit('aaa111', { content: at(7, PC2) }, { text: '삭제 후 수정' })], PC2);
    expect(await row()).toMatchObject({ deleted: false, text: '삭제 후 수정' });
  });

  it('시계가 크게 빠른 기기도 계속 이기지 못한다', async () => {
    await push(A, [edit('aaa111', { content: at(86_400) }, { text: '미래 시계' })]);
    const normal = `${Date.now() + 1000}-0000-${PC2}`;
    await push(A, [edit('aaa111', { content: normal }, { text: '정상 시계' })], PC2);
    expect((await row())['text']).toBe('정상 시계');
  });

  it('day_notes는 열마다 따로 병합한다', async () => {
    const note = (clocks: object, cols: object) => ({ table: 'day_notes', scope: 'day', scope_key: '2026-12-03', clocks, ...cols });
    await push(A, [note({ memo: at(5) }, { memo: '메모' })]);
    await push(A, [note({ headline: at(3), memo: at(3) }, { headline: '제목', memo: '옛 메모' })], PC2);
    const n = (await pull(A)).rows.find((r) => r['table'] === 'day_notes');
    expect(n).toMatchObject({ headline: '제목', memo: '메모' });
  });
});

describe('앱과 서버의 병합 규칙', () => {
  it('같은 변경을 넣으면 결과가 같다', async () => {
    let seed = 11;
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const values: Record<string, unknown[]> = {
      deleted: [true, false], priority: ['high', null], kind: ['task', 'event'], scope: ['day', 'inbox'],
    };
    const first = newItem('aaa111') as unknown as Change<ItemData>;
    await push(A, [first]);
    let local = mergeRow({ clocks: {}, deleted: false } as unknown as Synced<ItemData>, first, ITEM_GROUPS);
    const groups = Object.entries(ITEM_GROUPS);
    for (let t = 0; t < 200; t++) {
      const change: Record<string, unknown> = { table: 'items', id: 'aaa111', origin: `${PC1}-aaa111` };
      const clocks: Record<string, string> = {};
      for (const [group, cols] of groups.filter(() => rnd(3) === 0)) {
        clocks[group] = nextHlc(null, rnd(2) ? PC1 : PC2, T0 + rnd(50));
        for (const c of cols) change[c] = (values[c] ?? [`v${rnd(4)}`])[rnd(values[c]?.length ?? 1)];
      }
      change['clocks'] = clocks;
      expect((await push(A, [change])).results).toEqual(['ok']);
      local = mergeRow(local, change as unknown as Change<ItemData>, ITEM_GROUPS);
      const server = (await pull(A)).rows[0]!;
      for (const col of ['clocks', ...groups.flatMap(([, cols]) => cols)]) {
        expect([t, col, server[col] ?? null]).toEqual([t, col, (local as unknown as Record<string, unknown>)[col] ?? null]);
      }
    }
  }, 30_000);
});

describe('거절', () => {
  it('id_taken, missing, invalid는 그 항목만 건너뛴다', async () => {
    await push(A, [newItem('aaa111')]);
    const r = await push(A, [
      newItem('aaa111', 9, { origin: `${PC2}-other`, text: '다른 항목' }),
      edit('aaa111', { content: at(9) }, { origin: undefined, text: '출처 없음' }),
      edit('zzz999', { status: at(1) }, { status: 'x' }),
      newItem('bad001', 0, { kind: '없는 종류' }),
      newItem('bad002', 0, { clocks: { content: 'x', status: 'x', dates: 'x', time: 'x', place: 'x' } }),
      newItem('bad003', 0, { origin: undefined }),
      { table: 'users' },
      newItem('bbb222'),
    ]);
    expect(r.results).toEqual(['id_taken', 'id_taken', 'missing', 'invalid', 'invalid', 'invalid', 'invalid', 'ok']);
    expect((await pull(A)).rows.map((x) => [x['id'], x['text']])).toEqual([['aaa111', '메일 쓰기'], ['bbb222', '메일 쓰기']]);
  });
});

describe('files (통째 파일)', () => {
  const file = (path: string, content: string, sec: number, device = PC1) => ({ table: 'files', path, content, clocks: { content: at(sec, device) } });

  it('파일 전체를 나중에 고친 쪽이 갖고, 지우기·되살리기도 시각 순서', async () => {
    expect((await push(A, [file('Roadmap/공부.md', '# 처음\n', 0)])).results).toEqual(['ok']);
    await push(A, [file('Roadmap/공부.md', '# 나중\n', 5)]);
    await push(A, [file('Roadmap/공부.md', '# 늦게 도착한 먼저\n', 3, PC2)], PC2);
    const got = await pull(A);
    expect(got.rows).toEqual([expect.objectContaining({ table: 'files', path: 'Roadmap/공부.md', content: '# 나중\n', deleted: false })]);
    expect(got.rows[0]).not.toHaveProperty('user_id');

    await push(A, [{ table: 'files', path: 'Roadmap/공부.md', deleted: true, clocks: { deleted: at(6) } }]);
    expect((await pull(A, got.rev)).rows[0]).toMatchObject({ deleted: true, content: '# 나중\n' });
    await push(A, [file('Roadmap/공부.md', '# 삭제 후 수정\n', 7, PC2)], PC2);
    expect((await pull(A)).rows[0]).toMatchObject({ deleted: false, content: '# 삭제 후 수정\n' });
  });

  it('서버에 없는 파일의 삭제는 missing, Roadmap 밖 경로는 invalid', async () => {
    const r = await push(A, [
      { table: 'files', path: 'Roadmap/x.md', deleted: true, clocks: { deleted: at(1) } },
      file('Daily/2026-12-03.md', 'x', 1),
      file('Roadmap/../secret.md', 'x', 1),
      file('Roadmap/a/b.md', 'x', 1),
      file('Roadmap/_everyday.md', '- [ ] 물 🆔 abc123\n', 1),
    ]);
    expect(r.results).toEqual(['missing', 'invalid', 'invalid', 'invalid', 'ok']);
  });

  it('다른 사용자에게 안 보이고, 직접 쓸 수 없고, 탈퇴하면 지워진다', async () => {
    await push(A, [file('Roadmap/a.md', 'A', 0)]);
    await push(B, [file('Roadmap/a.md', 'B', 0)]);
    expect((await pull(B)).rows.map((r) => r['content'])).toEqual(['B']);
    await expect(as(A, `update files set content = 'x'`)).rejects.toThrow(/permission denied/);
    await as(A, 'select delete_account()');
    expect((await db.query<{ content: string }>('select content from files')).rows).toEqual([{ content: 'B' }]);
  });
});

describe('권한', () => {
  it('다른 사용자의 행은 안 보이고, 같은 id를 써도 섞이지 않는다', async () => {
    await push(A, [newItem('aaa111')]);
    expect((await pull(B)).rows).toEqual([]);
    expect(await as(B, 'select * from items')).toEqual([]);
    expect((await push(B, [newItem('aaa111', 0, { text: 'B의 항목' })])).results).toEqual(['ok']);
    expect((await pull(A)).rows[0]!['text']).toBe('메일 쓰기');
  });

  it('표에 직접 쓰거나 로그인 없이 부를 수 없다', async () => {
    await push(A, [newItem('aaa111')]);
    for (const sql of [`update items set text = 'x'`, 'delete from items', 'delete from day_notes', `select nextval('private.sync_rev')`]) {
      await expect(as(A, sql)).rejects.toThrow(/permission denied/);
    }
    for (const sql of ['select * from items', 'select pull_changes()', `select push_changes('${PC1}', '[]')`]) {
      await expect(as(null, sql)).rejects.toThrow(/permission denied/);
    }
  });

  it('기기는 본인 것만 등록하고 본다', async () => {
    await as(A, `insert into devices (id, name, platform) values ($1, '집 PC', 'windows')`, [PC1]);
    expect(await as(B, 'select * from devices')).toEqual([]);
    await expect(as(B, `insert into devices (id, user_id, name, platform) values ($1, $2, 'x', 'x')`, [PC2, A])).rejects.toThrow(/row-level security/);
  });

  it('탈퇴하면 본인의 데이터와 기록만 모두 지워진다', async () => {
    for (const u of [A, B]) {
      await push(u, [newItem('aaa111'), { table: 'day_notes', scope: 'day', scope_key: 'x', memo: 'm', clocks: { memo: at(0) } }]);
      await as(u, `insert into devices (id, name, platform) values ($1, 'PC', 'windows')`, [u]);
      await db.query('insert into auth.flow_state values ($1)', [u]);
      await db.query('insert into auth.audit_log_entries values ($1)', [JSON.stringify({ actor_id: u })]);
    }
    await expect(as(null, 'select delete_account()')).rejects.toThrow(/permission denied/);
    await as(A, 'select delete_account()');
    for (const t of ['auth.users', 'items', 'day_notes', 'devices', 'auth.flow_state', 'auth.audit_log_entries', 'realtime.messages']) {
      const rows = JSON.stringify((await db.query(`select * from ${t}`)).rows);
      expect([t, rows.includes(A), rows.includes(B)]).toEqual([t, false, true]);
    }
    await db.exec('delete from auth.flow_state; delete from auth.audit_log_entries');
  });
});

describe('Realtime', () => {
  it('바뀐 게 있을 때만 본인 채널에 신호를 한 번 보낸다', async () => {
    const { rev } = await push(A, [newItem('aaa111'), newItem('bbb222')]);
    await push(A, [newItem('aaa111')]);
    expect(await signals()).toEqual([{ topic: `sync:${A}`, payload: { rev, device_id: PC1 } }]);
  });

  it('본인 채널만 구독할 수 있고, 직접 보낼 수는 없다', async () => {
    await push(A, [newItem('aaa111')]);
    await db.query(`select set_config('test.topic', $1, false)`, [`sync:${A}`]);
    expect(await as(A, 'select * from realtime.messages')).toHaveLength(1);
    expect(await as(B, 'select * from realtime.messages')).toHaveLength(0);
    await expect(as(A, `insert into realtime.messages values ('sync:${A}', 'broadcast')`)).rejects.toThrow(/row-level security/);
  });
});
