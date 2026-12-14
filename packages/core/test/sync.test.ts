import { describe, expect, it } from 'vitest';
import {
  ITEM_GROUPS, NOTE_GROUPS, assignIds, diffRow, itemNotes, mergeRow, nextHlc, parseDocument, readItems, readNote, scopePath, writeItems, writeNote,
  type ItemData, type NoteData, type Synced,
} from '../src/index.js';

const DAY = 'Daily/2026-12-03.md';
const parse = (s: string, file = DAY) => parseDocument(s, file);
const SAMPLE = `---
date: 2026-12-03
headline: 제목
tags:
- 업무
---
머리글

## 할 일
- [ ] 10:00-11:00 회의 준비 #업무 ⏫ 📅 2026-12-05 🆔 aaa111
  딸린 글
  - [x] 자료 🆔 bbb222 ✅ 2026-12-02
  - [/] 🔁 every week 정리 ⛔ zzz999 🆔 ccc333
- 14:00 통화 🆔 ddd444
* 종일 연차 🆔 eee555

- [ ] 

## 링크
- [ ] 이 섹션은 항목이 아님

## 메모
첫 줄

둘째 줄
`;
const keysOf = (rows: ItemData[]) => new Map(rows.map((r) => [r.id, r.sort_key]));
const body = (lines: string[]) => lines.filter((l) => l.includes('🆔')).map((l) => l.replace(/ 🆔.*/, ''));
const DEV = '11111111-1111-4111-8111-111111111111';

describe('항목 읽기', () => {
  it('줄을 행으로 바꾼다', () => {
    const rows = readItems(parse(SAMPLE));
    expect(rows.map((r) => [r.id, r.parent_id, r.kind])).toEqual([
      ['aaa111', null, 'task'], ['bbb222', 'aaa111', 'task'], ['ccc333', 'aaa111', 'task'], ['ddd444', null, 'event'], ['eee555', null, 'allday'],
    ]);
    expect(rows[0]).toMatchObject({ text: '회의 준비 #업무', priority: 'high', due: '2026-12-05', time_start: '10:00', time_end: '11:00', scope: 'day', scope_key: '2026-12-03', section: '할 일' });
    expect(rows[1]).toMatchObject({ status: 'x', done_on: '2026-12-02' });
    expect(rows[2]!.status).toBe('/');
  });

  it('옮긴 항목만 정렬 키가 바뀐다', () => {
    const list = (ids: string[]) => parse(`## 할 일\n${ids.map((i) => `- [ ] ${i} 🆔 ${i}`).join('\n')}`);
    const before = keysOf(readItems(list(['a', 'b', 'c', 'd', 'e'])));
    const after = readItems(list(['b', 'c', 'd', 'a', 'new', 'e']), before);
    expect(after.filter((r) => r.sort_key !== before.get(r.id)).map((r) => r.id)).toEqual(['a', 'new']);
    expect(after.map((r) => r.sort_key)).toEqual(after.map((r) => r.sort_key).sort());
    // 키가 같아진 항목(두 기기가 같은 자리에 추가)은 새 키로 풀린다
    const tied = readItems(list(['a', 'b']), new Map([['a', 'a0'], ['b', 'a0']]));
    expect(tied[0]!.sort_key < tied[1]!.sort_key).toBe(true);
    expect(readItems(list(['a', 'b']), new Map([['a', 'zz'], ['b', '']])).map((r) => r.sort_key)).toEqual(['a0', 'a1']);
  });

  it('모든 항목에 겹치지 않는 ID를 붙이고 빈 줄은 건너뛴다', () => {
    const a = parse('## 할 일\n- [ ] 하나\n- 종일 연차\n- [ ] 원본 🆔 aaa111 📅 2026-12-05\n- [ ] \n');
    const b = parse('## 할 일\n- [ ] 복사본 🆔 aaa111 📅 2026-12-05\n', 'Inbox.md');
    const out = assignIds([a, b]);
    const la = out.get(DAY)!;
    expect(la[1]).toMatch(/^- \[ \] 하나 🆔 \w{6}$/);
    expect(la[2]).toMatch(/^- 종일 연차 🆔 \w{6}$/);
    expect(la.slice(3)).toEqual(a.lines.slice(3));
    expect(out.get('Inbox.md')![1]).toMatch(/^- \[ \] 복사본 🆔 (?!aaa111)\w{6} 📅 2026-12-05$/);
    expect(assignIds([parse(la.join('\n')), parse(out.get('Inbox.md')!.join('\n'), 'Inbox.md')]).size).toBe(0);
  });
});

describe('항목 쓰기', () => {
  it('같으면 한 글자도 바꾸지 않는다', () => {
    const doc = parse(SAMPLE);
    expect(writeItems(doc, readItems(doc))).toEqual(doc.lines);
  });

  it('바뀐 줄만 고친다', () => {
    const doc = parse(SAMPLE);
    const rows = readItems(doc).map((r) => (r.id === 'bbb222' ? { ...r, text: '새 자료' } : r));
    const out = writeItems(doc, rows);
    const changed = out.flatMap((l, i) => (l === doc.lines[i] ? [] : [l]));
    expect(out).toHaveLength(doc.lines.length);
    expect(changed).toEqual(['  - [x] 새 자료 🆔 bbb222 ✅ 2026-12-02']);
  });

  it('부모를 옮기면 하위 항목과 딸린 글도 따라가고, 다른 부모 밑으로 들어가면 들여쓴다', () => {
    const doc = parse(SAMPLE);
    const rows = readItems(doc).map((r) => (r.id === 'aaa111' ? { ...r, parent_id: 'ddd444' } : r));
    const out = writeItems(doc, rows);
    const at = out.findIndex((l) => l.includes('ddd444'));
    expect(out.slice(at, at + 4).map((l) => l.replace(/ 🆔.*/, ''))).toEqual([
      '- 14:00 통화', '  - [ ] 10:00-11:00 회의 준비 #업무 ⏫ 📅 2026-12-05', '    딸린 글', '    - [x] 자료',
    ]);
  });

  it('지운 항목의 하위는 남기고, 동기화하지 않는 줄도 남긴다', () => {
    const doc = parse('## 할 일\n- [ ] 부모 🆔 aaa111\n  딸린 글\n  - [ ] 자식 🆔 bbb222\n  - [ ] 방금 쓴 줄\n\n일반 글\n');
    const out = writeItems(doc, readItems(doc).filter((r) => r.id !== 'aaa111'));
    expect(out.join('\n')).toContain('- [ ] 자식 🆔 bbb222');
    expect(out.join('\n')).toContain('방금 쓴 줄');
    expect(out.join('\n')).toContain('일반 글');
    expect(out.join('\n')).not.toContain('딸린 글');
    expect(readItems(parse(out.join('\n')))[0]!.parent_id).toBeNull();
  });

  it('다른 파일로 옮긴 항목은 딸린 글을 가져가고, 없는 섹션은 만든다', () => {
    const from = parse(SAMPLE);
    const row = { ...readItems(from)[0]!, scope: 'inbox' as const, scope_key: '' };
    const out = writeItems(parse('', 'Inbox.md'), [row], itemNotes(from));
    expect(out.join('\n').trim()).toBe('## 할 일\n- [ ] 10:00-11:00 회의 준비 #업무 ⏫ 📅 2026-12-05 🆔 aaa111\n  딸린 글');
  });

  it('메모: 읽고, 바뀐 메모만 고치고, 메모 열이 없는 행은 파일 메모를 그대로 둔다', () => {
    const doc = parse(SAMPLE);
    const rows = readItems(doc);
    expect(rows.find((r) => r.id === 'aaa111')!.memo).toBe('딸린 글');
    const out = writeItems(doc, rows.map((r) => (r.id === 'aaa111' ? { ...r, memo: '새 메모\n둘째 줄' } : r.id === 'ddd444' ? { ...r, memo: '통화 메모' } : r)));
    expect(out.join('\n')).toContain('회의 준비 #업무 ⏫ 📅 2026-12-05 🆔 aaa111\n  새 메모\n  둘째 줄\n  - [x] 자료');
    expect(out.join('\n')).toContain('- 14:00 통화 🆔 ddd444\n  통화 메모\n* 종일');
    const old = rows.map(({ memo: _m, ...r }) => r as ItemData);
    expect(writeItems(doc, old)).toEqual(doc.lines);
    const cleared = writeItems(doc, rows.map((r) => (r.id === 'aaa111' ? { ...r, memo: null } : r)));
    expect(cleared.join('\n')).not.toContain('딸린 글');
  });

  it('서로 부모가 되거나 부모가 없는 항목도 사라지지 않는다', () => {
    const rows = readItems(parse(SAMPLE)).map((r) => ({ ...r, parent_id: { aaa111: 'bbb222', bbb222: 'aaa111', ccc333: '없음' }[r.id] ?? null }));
    const out = writeItems(parse('', DAY), rows);
    expect(body(out)).toHaveLength(5);
  });

  it('무작위 문서: 다른 기기에 새로 써도 같은 항목이 되고, 순서를 바꿔도 그대로 반영된다', () => {
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let t = 0; t < 300; t++) {
      let depth = 0;
      const make = (n: number) => {
        const ids = Array.from({ length: n }, (_, i) => `i${i}`).sort(() => rnd(3) - 1);
        depth = 0;
        const step = ['  ', '    ', '\t'][rnd(3)]!;
        const lines = ids.map((id) => {
          const l = `${step.repeat(depth)}- ${['[ ] ', '[x] ', '09:00 ', '종일 ', ''][rnd(5)]}글${rnd(3)} 🆔 ${id}`;
          depth = rnd(depth + 2);
          return l;
        });
        return parse(`---\ndate: 2026-12-03\n---\n## 할 일\n${lines.join('\n')}\n\n## 메모\n글\n`);
      };
      const n = 1 + rnd(8);
      const a = make(n);
      const b = make(1 + rnd(8));
      const want = readItems(a);
      for (const target of [b, parse('', DAY)]) {
        const got = parse(writeItems(target, want).join('\n'));
        expect(readItems(got, keysOf(want))).toEqual(want);
      }
    }
  });
});

describe('항목이 아닌 부분', () => {
  it('읽고 다시 써도 같다', () => {
    const doc = parse(SAMPLE);
    const note = readNote(doc) as NoteData;
    expect(note).toEqual({
      scope: 'day', scope_key: '2026-12-03', headline: '제목', memo: '첫 줄\n\n둘째 줄',
      extra_sections: '머리글\n## 링크\n- [ ] 이 섹션은 항목이 아님', frontmatter_extra: { tags: ['업무'] },
    });
    expect(writeNote(doc, note)).toEqual(doc.lines);
  });

  it('다른 기기의 빈 파일에 쓰고, 바꾸고, 지울 수 있다', () => {
    const note = readNote(parse(SAMPLE)) as NoteData;
    const empty = parse('---\ndate: 2026-12-03\n---\n## 할 일\n- [ ] 항목 🆔 aaa111\n\n## 메모\n');
    const write = (doc: typeof empty, n: NoteData) => parse(writeNote(doc, n).join('\n'));
    const copied = write(empty, note);
    expect(readNote(copied)).toEqual(note);
    const next: NoteData = { ...note, headline: '회의: 10시', memo: '바꿈', extra_sections: '---\n새 글\n---\n## 링크\n하나\n## 더\n둘', frontmatter_extra: { a: [1, { b: 'c' }] } };
    const changed = write(copied, next);
    expect(readNote(changed)).toEqual(next);
    const cleared: NoteData = { ...note, headline: null, memo: null, extra_sections: null, frontmatter_extra: null };
    const done = write(changed, cleared);
    expect(readNote(done)).toEqual(cleared);
    expect(readItems(done)).toHaveLength(1);
  });

  it('쓰는 중이라 깨진 frontmatter는 다른 기기의 값을 지우지 않는다', () => {
    const broken = readNote(parse('---\nheadline: 회의: 10시\n---\n## 메모\n글\n'))!;
    expect(broken).not.toHaveProperty('headline');
    const base = readNote(parse(SAMPLE)) as NoteData;
    expect(Object.keys(diffRow(base, broken, NOTE_GROUPS, nextHlc(null, DEV))!.clocks)).toEqual(['memo', 'extra_sections']);
  });

  it('서버 값으로 엉뚱한 경로를 만들지 않는다', () => {
    expect(scopePath('day', '2026-12-03')).toBe(DAY);
    expect(scopePath('inbox', '')).toBe('Inbox.md');
    expect(scopePath('day', '../../x')).toBeNull();
  });
});

describe('병합', () => {
  it('HLC는 항상 커지고, 시계가 느려도 이미 본 변경보다 뒤다', () => {
    const a = nextHlc(null, DEV, 1_000);
    const b = nextHlc(a, DEV, 1_000);
    const c = nextHlc(b, DEV, 500);
    expect([a, b, c]).toEqual([...[c, b, a]].sort());
    expect(nextHlc(`0000000001000-9999-${DEV}`, DEV, 0)).toBe(`0000000001001-0000-${DEV}`);
  });

  it('바뀐 묶음만 보내고, 다른 묶음끼리는 둘 다 남는다', () => {
    const base = readItems(parse(SAMPLE))[0]!;
    const row: Synced<ItemData> = { ...base, deleted: false, clocks: {} };
    const done = diffRow(base, { ...base, status: 'x', done_on: '2026-12-03' }, ITEM_GROUPS, nextHlc(null, DEV, 5))!;
    expect(done).toEqual({ clocks: { status: expect.any(String) }, status: 'x', done_on: '2026-12-03' });
    expect(diffRow(base, { ...base }, ITEM_GROUPS, 'x')).toBeNull();
    const due = diffRow(base, { ...base, due: null }, ITEM_GROUPS, nextHlc(null, DEV, 3))!;
    expect(mergeRow(mergeRow(row, done, ITEM_GROUPS), due, ITEM_GROUPS)).toMatchObject({ status: 'x', due: null });
  });
});
