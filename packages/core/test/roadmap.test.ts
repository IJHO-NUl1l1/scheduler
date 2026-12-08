import { afterEach, describe, expect, it } from 'vitest';
import {
  addEveryday,
  addHeading,
  addRoadmapItems,
  addSection,
  renameSection,
  deleteSection,
  autoPull,
  cadenceAllows,
  completeTask,
  deleteTask,
  formatCadence,
  getDay,
  getRoadmap,
  getRoutines,
  getToday,
  moveTask,
  parseCadence,
  parseCategoryLine,
  parseDocument,
  parseHeadingTitle,
  parseLine,
  parseMeta,
  pullFromRoadmap,
  readItems,
  removeCategory,
  resolveTag,
  scheduleFromRoadmap,
  setCategories,
  setRoutineDone,
  propagateRoutine,
  getRange,
  removeRoutine,
  setTaskTime,
  updateTask,
  splitReps,
  stripCategoryTags,
  tagItems,
  updateHeading,
  upsertCategory,
} from '../src/index.js';
import { makeVault } from './helpers.js';

const STUDY = [
  '---',
  'kind: study',
  'tags: [study]',
  '---',
  '- [ ] 맨 앞 할 일 🆔 l00001',
  '',
  '## Ethernaut #programming',
  '> 🔗 https://ethernaut.openzeppelin.com/ · 📥 1/day 평일 · 🧩 문제 풀기, velog 작성',
  '### 입문 📅 2027-01',
  '- [ ] 00 Hello Ethernaut 🆔 e00001',
  '- [ ] 01 Fallback 🆔 e00002',
  '  - [ ] 메모 #language 🆔 e00003',
  '### 중급 ⏸',
  '- [ ] 13 Gatekeeper One 🆔 e00014',
  '',
  '## 토익',
  '- [ ] 시제 정리 3×15 🆔 t00001',
  '',
].join('\n');

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
});

async function vaultWith(files: Record<string, string>) {
  const v = await makeVault(files);
  cleanup = v.cleanup;
  return v;
}

describe('형식', () => {
  it('카테고리 줄', () => {
    expect(parseCategoryLine('- 공부 #Study 🎨 #5B7CFA')).toEqual({ name: '공부', tag: 'study', color: '#5b7cfa' });
    expect(parseCategoryLine('- 운동 #workout')).toEqual({ name: '운동', tag: 'workout', color: '' });
    expect(parseCategoryLine('- 태그 없음')).toBeNull();
  });

  it('제목 줄', () => {
    expect(parseHeadingTitle('Ethernaut #programming 📅 2027-01 ⏸')).toEqual({ name: 'Ethernaut', tags: ['programming'], target: '2027-01', paused: true });
    expect(parseHeadingTitle('C# 기초')).toEqual({ name: 'C# 기초', tags: [], paused: false });
  });

  it('설정 줄', () => {
    const m = parseMeta(['> 🔗 https://a.b/c?d=1 · 📥 2/day 월수금 · 🧩 풀기, 정리', '> 🎯 y3c8d0 · 모르는 것']);
    expect(m).toEqual({ source: 'https://a.b/c?d=1', cadence: { perDay: 2, days: [1, 3, 5] }, template: ['풀기', '정리'], goal: 'y3c8d0', extra: ['모르는 것'] });
  });

  it('꺼내기 규칙', () => {
    expect(parseCadence('1/day 평일')).toEqual({ perDay: 1, days: [1, 2, 3, 4, 5] });
    expect(parseCadence('1/day')).toEqual({ perDay: 1, days: [] });
    expect(parseCadence('1/day 월화수목금토일')).toEqual({ perDay: 1, days: [] });
    expect(parseCadence('1/day 아무')).toBeNull();
    expect(formatCadence({ perDay: 2, days: [0, 6] })).toBe('2/day 주말');
    expect(formatCadence({ perDay: 1, days: [0, 1, 3] })).toBe('1/day 월수일');
    expect(cadenceAllows({ perDay: 1, days: [1, 2, 3, 4, 5] }, '2026-12-12')).toBe(false); // 토
    expect(cadenceAllows({ perDay: 1, days: [1, 2, 3, 4, 5] }, '2026-12-14')).toBe(true); // 월
  });

  it('반복 표기', () => {
    expect(splitReps('스쿼트 3×15')).toEqual({ text: '스쿼트', reps: '3×15' });
    expect(splitReps('스쿼트 3 x 15 #workout')).toEqual({ text: '스쿼트 #workout', reps: '3×15' });
    expect(splitReps('러닝 30분')).toEqual({ text: '러닝', reps: '30분' });
    expect(splitReps('2026년 계획')).toEqual({ text: '2026년 계획' });
  });

  it('카테고리 태그만 뺀 글', () => {
    const cats = [{ name: '공부', tag: 'study', color: '#5b7cfa' }];
    expect(stripCategoryTags('풀기 #Study #모름', cats)).toBe('풀기 #모름');
    expect(stripCategoryTags('#study', cats)).toBe('#study');
    expect(stripCategoryTags('C# 기초 #study', cats)).toBe('C# 기초');
  });

  it('📌 원본 ID', () => {
    const p = parseLine('- [ ] 01 Fallback #programming ⏳ 2026-12-09 📌 e00002 🆔 d00001')!;
    expect(p.origin).toBe('e00002');
    expect(p.text).toBe('01 Fallback #programming');
  });
});

describe('로드맵 파일 읽기', () => {
  const doc = parseDocument(STUDY, 'Roadmap/공부.md');

  it('모든 목록 줄이 항목, 제목 줄 번호를 단다', () => {
    expect(doc.type).toBe('roadmap');
    expect(doc.items.map((i) => [i.id, i.headingLine])).toEqual([
      ['l00001', undefined],
      ['e00001', 8],
      ['e00002', 8],
      ['e00003', 8],
      ['e00014', 12],
      ['t00001', 15],
    ]);
    expect(doc.headings.map((h) => [h.level, h.title.name, h.parentLine])).toEqual([
      [2, 'Ethernaut', undefined],
      [3, '입문', 6],
      [3, '중급', 6],
      [2, '토익', undefined],
    ]);
    expect(doc.headings[0]!.meta.template).toEqual(['문제 풀기', 'velog 작성']);
  });

  it('색 태그 상속: 자기 → 부모 → 소제목 → 대제목 → 섹션', () => {
    const tag = (id: string) => resolveTag(doc, doc.items.find((i) => i.id === id)!);
    expect(tag('e00001')).toBe('programming');
    expect(tag('e00003')).toBe('language');
    expect(tag('t00001')).toBe('study');
    expect(tag('l00001')).toBe('study');
  });

  it('Inbox·Daily는 예전대로', () => {
    const d = parseDocument('## 할 일\n- [ ] a\n## 다른 것\n- [ ] b\n', 'Inbox.md');
    expect(d.items.map((i) => i.text)).toEqual(['a']);
    expect(d.headings).toEqual([]);
  });
});

describe('카테고리', () => {
  it('목록을 정하고, 기본 색을 채우고, 다른 줄은 보존한다', async () => {
    const { vault, read } = await vaultWith({ 'Roadmap/_categories.md': '<!-- 메모 -->\n- 옛것 #old 🎨 #111111\n끝 줄\n' });
    const cats = await setCategories(vault, [
      { name: '공부', tag: 'study', color: '#5b7cfa' },
      { name: '운동', tag: '#Workout' },
      { name: '옛것 이름만', tag: 'old' },
    ]);
    expect(cats.map((c) => `${c.tag} ${c.color}`)).toEqual(['study #5b7cfa', 'workout #8b5cf6', 'old #111111']);
    expect(await read('Roadmap/_categories.md')).toBe('<!-- 메모 -->\n- 공부 #study 🎨 #5b7cfa\n- 운동 #workout 🎨 #8b5cf6\n- 옛것 이름만 #old 🎨 #111111\n끝 줄\n');

    await upsertCategory(vault, { tag: 'workout', color: '22a06b' });
    await upsertCategory(vault, { tag: 'etc', name: '기타' });
    await removeCategory(vault, 'old');
    expect((await getRoadmap(vault)).categories.map((c) => `${c.name} ${c.tag} ${c.color}`)).toEqual(['공부 study #5b7cfa', '운동 workout #22a06b', '기타 etc #8b5cf6']);
    await expect(setCategories(vault, [{ tag: 'a' }, { tag: 'A' }])).rejects.toThrow('겹침');
    await expect(upsertCategory(vault, { tag: 'bad tag' })).rejects.toThrow('태그 형식');
  });
});

describe('섹션·제목·항목 만들기', () => {
  it('없는 섹션·제목은 만들면서 한 번에 넣는다', async () => {
    const { vault, read } = await vaultWith({});
    await addSection(vault, { name: '공부', kind: 'study', tags: ['study'], order: 1 });
    await addRoadmapItems(vault, { section: '공부', heading: 'Ethernaut', subheading: '입문', items: ['00 Hello', { text: '01 Fallback', children: ['풀기'] }] });
    await addRoadmapItems(vault, { section: '공부', heading: 'Ethernaut', subheading: '중급', items: ['13 Gate'] });
    await addRoadmapItems(vault, { section: '공부', heading: 'Ethernaut', subheading: '입문', items: ['02 Fallout'] });
    await updateHeading(vault, '공부', 'Ethernaut', undefined, { tags: ['programming'], cadence: '1/day 평일', template: ['문제 풀기', 'velog'], source: 'https://x.y' });
    await updateHeading(vault, '공부', 'Ethernaut', '중급', { target: '2027-02' });
    await addRoadmapItems(vault, { section: '운동', heading: '하체', items: ['스쿼트 3×15'] });

    const text = (await read('Roadmap/공부.md')).replace(/🆔 [a-z0-9]{6}/g, '🆔 x');
    expect(text).toBe(
      [
        '---',
        'kind: study',
        'tags: [study]',
        'order: 1',
        '---',
        '## Ethernaut #programming',
        '> 🔗 https://x.y · 📥 1/day 평일 · 🧩 문제 풀기, velog',
        '### 입문',
        '- [ ] 00 Hello 🆔 x',
        '- [ ] 01 Fallback 🆔 x',
        '  - [ ] 풀기 🆔 x',
        '- [ ] 02 Fallout 🆔 x',
        '### 중급 📅 2027-02',
        '- [ ] 13 Gate 🆔 x',
        '',
      ].join('\n'),
    );
    expect(await read('Roadmap/운동.md')).toMatch(/^---\nkind: list\n---\n## 하체\n- \[ \] 스쿼트 3×15 🆔 [a-z0-9]{6}\n$/);

    const r = await getRoadmap(vault);
    expect(r.sections.map((s) => [s.name, s.kind, s.done, s.total])).toEqual([
      ['공부', 'study', 0, 4],
      ['운동', 'list', 0, 1],
    ]);
    const eth = r.sections[0]!.headings[0]!;
    expect([eth.name, eth.tag, eth.children.map((c) => `${c.name}:${c.total}`)]).toEqual(['Ethernaut', 'programming', ['입문:3', '중급:1']]);
    expect(eth.children[0]!.items[0]!.tag).toBe('programming');
    await expect(addSection(vault, { name: '공부' })).rejects.toThrow('이미 있는');
    await expect(addSection(vault, { name: '_x' })).rejects.toThrow('쓸 수 없는');
    await expect(addHeading(vault, { section: '공부', name: 'ethernaut' })).rejects.toThrow('이미 있는');
  });

  it('섹션 이름 바꾸기·지우기', async () => {
    const { vault, read } = await vaultWith({ 'Roadmap/공부.md': STUDY, 'Roadmap/운동.md': '---\nkind: workout\n---\n' });
    await pullFromRoadmap(vault, 'e00001', '2026-12-14');
    await renameSection(vault, '공부', '스터디');
    expect(await read('Roadmap/스터디.md')).toContain('00 Hello Ethernaut ⏳ 2026-12-14 🆔 e00001');
    expect(await vault.read('Roadmap/공부.md')).toBeNull();
    // 이름이 바뀌어도 꺼낸 할 일과 이어져 있다
    const t = (await getDay(vault, '2026-12-14')).items[0]!;
    await completeTask(vault, t.id!, '2026-12-14');
    expect(await read('Roadmap/스터디.md')).toContain('[x] 00 Hello Ethernaut');
    await expect(renameSection(vault, '스터디', '운동')).rejects.toThrow('이미 있는');
    await renameSection(vault, '운동', 'Workout');
    await renameSection(vault, 'workout', 'WORKOUT');
    expect((await getRoadmap(vault)).sections.map((x) => x.name).sort()).toEqual(['WORKOUT', '스터디']);
    await deleteSection(vault, 'WORKOUT');
    expect((await getRoadmap(vault)).sections.map((x) => x.name)).toEqual(['스터디']);
  });

  it('태그 붙이기·떼기', async () => {
    const { vault, read } = await vaultWith({ 'Roadmap/공부.md': STUDY });
    await tagItems(vault, ['t00001', 'e00001'], '#Language');
    await tagItems(vault, ['e00001'], 'language');
    await tagItems(vault, ['e00003'], 'language', true);
    const text = await read('Roadmap/공부.md');
    expect(text).toContain('- [ ] 시제 정리 3×15 #language 🆔 t00001');
    expect(text).toContain('- [ ] 00 Hello Ethernaut #language 🆔 e00001');
    expect(text).toContain('  - [ ] 메모 🆔 e00003');
  });
});

describe('꺼내기', () => {
  const DAY = 'Daily/2026-12-14.md';

  it('템플릿 하위 할 일과 태그를 붙여 꺼내고, 완료·이동·삭제가 원본에 반영된다', async () => {
    const { vault, read } = await vaultWith({ 'Roadmap/공부.md': STUDY });
    const t = await pullFromRoadmap(vault, 'e00001', '2026-12-14');
    expect(t.origin).toBe('e00001');
    const day = await read(DAY);
    expect(day).toMatch(/## 할 일\n- \[ \] 00 Hello Ethernaut #programming 📌 e00001 🆔 (\w{6})\n {2}- \[ \] 문제 풀기 🆔 \w{6}\n {2}- \[ \] velog 작성 🆔 \w{6}\n/);
    expect(await read('Roadmap/공부.md')).toContain('- [ ] 00 Hello Ethernaut ⏳ 2026-12-14 🆔 e00001');

    // 하위 둘을 끝내면 부모가 자동 완료 → 원본도 완료
    const kids = (await getDay(vault, '2026-12-14')).items.filter((i) => i.parentLine !== undefined);
    for (const k of kids) await completeTask(vault, k.id!, '2026-12-14');
    expect(await read('Roadmap/공부.md')).toContain('- [x] 00 Hello Ethernaut ⏳ 2026-12-14 🆔 e00001 ✅ 2026-12-14');

    // 원본 쪽에서 완료 취소 → 꺼낸 할 일도 취소
    await completeTask(vault, 'e00001', '2026-12-14', false);
    expect(await read(DAY)).toContain(`- [ ] 00 Hello Ethernaut #programming 📌 e00001 🆔 ${t.id}`);

    // 다른 날로 옮기면 ⏳도 바뀐다, 다시 꺼내면 옮긴다
    await moveTask(vault, t.id!, '2026-12-15');
    expect(await read('Roadmap/공부.md')).toContain('⏳ 2026-12-15 🆔 e00001');
    await pullFromRoadmap(vault, 'e00001', '2026-12-16');
    expect(await read('Roadmap/공부.md')).toContain('⏳ 2026-12-16 🆔 e00001');
    expect((await getDay(vault, '2026-12-16')).items.filter((i) => i.origin === 'e00001')).toHaveLength(1);
    expect((await getDay(vault, '2026-12-15')).items).toHaveLength(0);

    // 지우면 ⏳를 뗀다
    await deleteTask(vault, t.id!);
    expect(await read('Roadmap/공부.md')).toContain('- [ ] 00 Hello Ethernaut 🆔 e00001');
  });

  it('원본 ⏳는 오늘·밀린 할 일에 안 나온다', async () => {
    const { vault } = await vaultWith({ 'Roadmap/공부.md': STUDY.replace('🆔 e00014', '⏳ 2026-12-01 🆔 e00014') });
    await pullFromRoadmap(vault, 'e00001', '2026-12-14');
    const today = await getToday(vault, new Date(2026, 11, 14, 9, 0));
    expect(today.items.map((x) => x.item.origin)).toEqual(['e00001', undefined, undefined]);
    expect(today.overdue).toEqual([]);
  });

  it('평일에 하루 1개씩 배치', async () => {
    const { vault, read } = await vaultWith({ 'Roadmap/공부.md': STUDY });
    // 2026-12-11 금 → 금, (토일 건너뜀) 월
    const out = await scheduleFromRoadmap(vault, { section: '공부', heading: 'Ethernaut', from: '2026-12-11' });
    expect(out.map((i) => `${i.fileDate} ${i.origin}`)).toEqual(['2026-12-11 e00001', '2026-12-14 e00002', '2026-12-15 e00014']);
    const two = await scheduleFromRoadmap(vault, { section: '공부', from: '2026-12-20', perDay: 2, days: '매일' });
    expect(two.map((i) => `${i.fileDate} ${i.origin}`)).toEqual(['2026-12-20 l00001', '2026-12-20 t00001']);
    expect(await read('Roadmap/공부.md')).toContain('⏳ 2026-12-11 🆔 e00001');
  });

  it('자동 꺼내기: 규칙 요일에만, 이미 꺼낸 만큼 빼고, 보류 제목은 건너뛴다', async () => {
    const { vault } = await vaultWith({ 'Roadmap/공부.md': STUDY });
    expect(await autoPull(vault, '2026-12-12')).toEqual([]); // 토
    const a = await autoPull(vault, '2026-12-14');
    expect(a.map((i) => i.origin)).toEqual(['e00001']);
    expect(await autoPull(vault, '2026-12-14')).toEqual([]);
    expect((await autoPull(vault, '2026-12-15', 0)).length).toBe(0);
    const b = await autoPull(vault, '2026-12-15');
    expect(b.map((i) => i.origin)).toEqual(['e00002']);
  });
});

describe('Every Day', () => {
  const files = () => ({
    'Roadmap/운동.md': '---\ntags: [workout]\n---\n## 하체\n- [ ] 스쿼트 3×15 🆔 w00001\n',
    'Daily/2026-12-08.md': '---\ndate: 2026-12-08\n---\n## 할 일\n- [ ] 일 🆔 a00001\n\n## 메모\n글\n',
  });
  const texts = async (vault: Awaited<ReturnType<typeof vaultWith>>['vault'], date: string) =>
    (await getDay(vault, date)).items.map((i) => `${i.time ? `${i.time.start} ` : ''}${i.text}${i.done ? ' ✓' : ''}`);

  it('만든 날부터 모든 날에 그날 할 일로 보인다 (파일에는 안 쓴다)', async () => {
    const { vault, read } = await vaultWith(files());
    const r = await addEveryday(vault, { fromRef: 'w00001' }, '2026-12-08');
    const w = await addEveryday(vault, { text: '07:00 영단어 30개 #language' }, '2026-12-08');
    expect(await read('Roadmap/_everyday.md')).toMatch(/^- \[ \] 스쿼트 3×15 #workout ➕ 2026-12-08 📌 w00001 🆔 \w{6}\n- \[ \] 07:00 영단어 30개 #language ➕ 2026-12-08 🆔 \w{6}\n$/u);
    expect(await texts(vault, '2026-12-08')).toEqual(['일', '스쿼트 3×15 #workout', '07:00 영단어 30개 #language']);
    expect(await texts(vault, '2027-03-01')).toEqual(['스쿼트 3×15 #workout', '07:00 영단어 30개 #language']);
    expect(await texts(vault, '2026-12-07')).toEqual([]);
    expect((await getDay(vault, '2027-03-01')).items[0]!.ref).toBe(`routine:${r.id}@2027-03-01`);
    expect(await vault.read('Daily/2027-03-01.md')).toBeNull();
    // 오늘 보기·알림에도 나오지만, 달력(기간 보기)에는 넣지 않는다
    const today = await getToday(vault, new Date(2026, 11, 9, 6, 0));
    expect(today.items.map((x) => x.item.text).sort()).toEqual(['스쿼트 3×15 #workout', '영단어 30개 #language']);
    expect((await getRange(vault, '2026-12-08', '2026-12-10')).map((d) => d.items.length)).toEqual([1]);
    void w;
  });

  it('같은 할 일을 여러 번 놓아도 루틴은 하나 (원본 📌로 기억)', async () => {
    const { vault, read } = await vaultWith(files());
    const a = await addEveryday(vault, { fromRef: 'w00001' }, '2026-12-08');
    const b = await addEveryday(vault, { fromRef: 'w00001' }, '2026-12-08');
    const c = await addEveryday(vault, { fromRef: a.id! }, '2026-12-08');
    const d = await addEveryday(vault, { fromRef: `routine:${a.id}@2026-12-09` }, '2026-12-08');
    expect([b.id, c.id, d.id]).toEqual([a.id, a.id, a.id]);
    expect(await read('Roadmap/_everyday.md')).toBe(`- [ ] 스쿼트 3×15 #workout ➕ 2026-12-08 📌 w00001 🆔 ${a.id}
`);
    // 틀에 원본이 있어도 그날 항목의 📌는 루틴을 가리킨다
    expect((await getDay(vault, '2026-12-09')).items[0]!.origin).toBe(a.id);
  });

  it('나중 수정이 이긴다: Daily에서 고치면 그날만, 틀에서 고치면 전체', async () => {
    const { vault, read } = await vaultWith(files());
    const w = await addEveryday(vault, { text: '07:00 영단어 30개' }, '2026-12-08');
    const ref = (date: string) => `routine:${w.id}@${date}`;

    // Daily에서 12/9 시간만 바꾸면 그날 항목이 실체화되고 그날만 바뀐다
    await setTaskTime(vault, ref('2026-12-09'), '08:00', '08:30');
    expect(await read('Daily/2026-12-09.md')).toMatch(new RegExp(`- \\[ \\] 08:00-08:30 영단어 30개 📌 ${w.id} 🆔 \\w{6}`, 'u'));
    expect(await texts(vault, '2026-12-10')).toEqual(['07:00 영단어 30개']);
    // 12/8 것은 완료
    await setRoutineDone(vault, w.id!, '2026-12-08', true);

    // 틀에서 시간을 바꾸면 오늘(12/8) 이후 미완료 항목도 틀로 맞춘다. 완료한 것은 그대로
    await setTaskTime(vault, w.id!, '21:00', '21:30');
    await propagateRoutine(vault, w.id!, '2026-12-08'); // 오늘을 12/8로 보고 한 번 더 (위 호출은 실제 오늘 기준)
    expect(await texts(vault, '2026-12-09')).toEqual(['21:00 영단어 30개']);
    expect(await texts(vault, '2026-12-10')).toEqual(['21:00 영단어 30개']);
    expect(await texts(vault, '2026-12-08')).toEqual(['일', '07:00 영단어 30개 ✓']);

    // 그 뒤 Daily에서 고치면 다시 그날만
    const real = (await getDay(vault, '2026-12-09')).items[0]!;
    await setTaskTime(vault, real.ref, '22:00');
    expect(await texts(vault, '2026-12-09')).toEqual(['22:00 영단어 30개']);
    expect(await texts(vault, '2026-12-10')).toEqual(['21:00 영단어 30개']);
    // 틀의 내용만 바꿔도 미완료 항목은 따라간다
    await updateTask(vault, w.id!, { text: '영단어 50개' });
    await propagateRoutine(vault, w.id!, '2026-12-08');
    expect(await texts(vault, '2026-12-09')).toEqual(['21:00 영단어 50개']);
  });

  it('그날만 빼기·옮기기 막기·틀 지우기', async () => {
    const { vault, read } = await vaultWith(files());
    const r = await addEveryday(vault, { text: '물 2L' }, '2026-12-01');
    await deleteTask(vault, `routine:${r.id}@2026-12-09`);
    expect(await read('Daily/2026-12-09.md')).toMatch(new RegExp(`- \\[-\\] 물 2L 📌 ${r.id} 🆔 \\w{6}`, 'u'));
    expect(await texts(vault, '2026-12-09')).toEqual([]);
    await expect(moveTask(vault, `routine:${r.id}@2026-12-10`, '2026-12-11')).rejects.toThrow('옮길 수 없음');

    await setRoutineDone(vault, r.id!, '2026-12-02', true);
    await vault.materializeRoutine(r.id!, '2026-12-12');
    await removeRoutine(vault, r.id!, '2026-12-08');
    expect(await read('Roadmap/_everyday.md')).not.toContain('물 2L');
    expect(await read('Daily/2026-12-02.md')).toContain('[x] 물 2L');
    expect(await read('Daily/2026-12-12.md')).not.toContain('물 2L');
    expect(await read('Daily/2026-12-09.md')).not.toContain('물 2L');
    expect(await texts(vault, '2026-12-20')).toEqual([]);
  });

  it('지난 날 못 한 루틴은 밀린 할 일이 아니고, 자동 꺼내기 총량에도 안 센다', async () => {
    const { vault } = await vaultWith({ ...files(), 'Roadmap/공부.md': STUDY });
    const r = await addEveryday(vault, { text: '물 2L' }, '2026-12-01');
    await vault.materializeRoutine(r.id!, '2026-12-05');
    expect((await getToday(vault, new Date(2026, 11, 8, 9, 0))).overdue).toEqual([]);
    await setRoutineDone(vault, r.id!, '2026-12-14', true);
    expect((await autoPull(vault, '2026-12-14', 1)).map((i) => i.origin)).toEqual(['e00001']);
    expect((await getRoutines(vault, '2026-12-14')).map((x) => x.doneToday)).toEqual([true]);
  });
});

describe('동기화', () => {
  it('📌는 본문에 붙여 보낸다', () => {
    const doc = parseDocument('## 할 일\n- [ ] 풀기 📌 e00001 🆔 d00001\n', 'Daily/2026-12-14.md');
    expect(readItems(doc)[0]!.text).toBe('풀기 📌 e00001');
  });

  it('로드맵 파일은 아직 동기화하지 않는다', () => {
    expect(readItems(parseDocument(STUDY, 'Roadmap/공부.md'))).toEqual([]);
  });
});
