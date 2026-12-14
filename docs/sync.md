# 동기화 기술 명세

## 구성

| 위치 | 역할 |
|---|---|
| `supabase/` | 표, RLS, 함수 (SQL 마이그레이션) |
| `packages/core/src/sync/` | md ↔ 행 변환, 비교, 병합 (순수 함수) |
| `apps/desktop/src/main/auth.ts`, `token-store.ts` | 로그인, 토큰 저장 |
| `apps/desktop/src/main/sync.ts`, `sync-remote.ts` | 올리기, 받기, md 반영 |

- 스택: Supabase Auth, Postgres, Realtime, `@supabase/supabase-js`
- 앱에는 공개 키만 넣는다. 토큰은 main에서 `safeStorage`로 암호화한다.
- 로그인하지 않으면 로컬 전용으로 동작한다.

## 로그인

- 방식: Google OAuth (PKCE). 이메일 로그인은 넣지 않는다.
- 흐름: 앱이 기본 브라우저로 Google 로그인 열기 → Supabase → `http://127.0.0.1:53682/callback`으로 돌아옴 → main이 코드를 세션으로 교환
- 임시 서버는 로그인하는 동안만 127.0.0.1에서 연다.

## 표

공통 열: `user_id uuid`, `clocks jsonb`, `deleted bool`, `device_id uuid`, `rev bigint`, `updated_at timestamptz`

| 표 | 기본 키 | 열 |
|---|---|---|
| `items` | `user_id, id` | `id`(🆔), `kind`, `scope`(day/month/year/inbox), `scope_key`, `section`, `parent_id`, `sort_key`, `memo`, `text`, `status`, `priority`, `time_start`, `time_end`, `due`, `scheduled`, `start_date`, `created_on`, `done_on`, `recurrence`, `extra`(안 씀, 모르는 기호는 `text`에 남는다), `origin`(만든 기기+시각), `source` |
| `day_notes` | `user_id, scope, scope_key` | `headline`, `memo`, `extra_sections`, `frontmatter_extra` |
| `files` | `user_id, path` | `path`(`Roadmap/….md`), `content`(파일 전체, 1MB까지) |
| `devices` | `id` | `user_id`, `name`, `platform`, `last_seen`, `last_rev` (공통 열 없음) |

RLS: `user_id = auth.uid()`인 행만 읽기. `items`, `day_notes`, `files` 쓰기는 `push_changes`로만 한다.

`files`는 줄 단위로 나누지 않고 파일 하나를 통째로 다룬다. 대상은 `Roadmap/` 바로 아래의 md 전부(섹션 파일, `_categories.md`, `_everyday.md`)다. 로드맵 줄의 🆔은 `items` 행을 만들지 않는다.

## 함수

| 함수 | 동작 |
|---|---|
| `push_changes(device, changes)` | `files` 변경은 `{ table: 'files', path, clocks, content 또는 deleted }`. 사용자별 잠금 → 병합 → `rev` 부여 → Realtime 신호. 한 번에 500개까지. 항목마다 `ok` / `id_taken`(`origin`이 다른 같은 id) / `missing`(서버에 없음, 모든 묶음을 넣어 재시도) / `invalid`(그 항목만 건너뜀) 반환 |
| `pull_changes(since_rev, max_rows)` | `rev > since_rev`인 행을 순서대로 `{ rows, rev, more }`로 반환 |

## Realtime

- 채널: `sync:<user_id>`, 비공개 Broadcast, 이벤트 `changed`, 내용 `{ rev, device_id }`
- 구독: 로그인한 기기의 Electron main. 로그아웃이나 앱 종료 때 해제
- 받기 시점: 구독 성립·재연결, 다른 기기의 신호, 5분 주기
- 권한: `realtime.messages` select 정책에서 `realtime.topic() = 'sync:' || auth.uid()`

## 병합

같은 묶음을 양쪽에서 고치면 나중 시각(HLC)이 이긴다. 묶음이 다르면 둘 다 반영한다.

| 묶음 | 열 |
|---|---|
| `content` | text, priority, recurrence |
| `status` | status, done_on |
| `dates` | due, scheduled, start_date, created_on |
| `time` | kind, time_start, time_end |
| `place` | scope, scope_key, section, parent_id, sort_key |
| `memo` | memo (항목 아래 들여쓴 글. 이 열을 모르는 예전 앱이 고쳐도 남는다) |
| `deleted` | deleted |

`day_notes`는 열마다 따로 비교한다. `files`는 `content`, `deleted` 두 묶음이라 양쪽에서 같은 파일을 고치면 나중에 고친 파일 전체가 남는다 (다른 파일끼리는 둘 다 반영). 삭제한 행은 `deleted`로 90일 보관하고, 삭제보다 나중에 고친 내용이 있으면 되살린다. HLC 형식은 `밀리초 13자리-카운터 4자리-기기 uuid`이고, 서버 시각보다 5분 넘게 빠르면 서버 시각으로 낮춘다.

## 앱 동작

- 로컬 상태: `<userData>/sync/<user_id>/state.json` (마지막 동기화 내용, 아직 못 올린 묶음, `rev`). 항상 md를 쓴 다음에 저장한다
- 한 번의 동기화: 파일과 상태 비교 → `pull_changes`와 병합해서 md 반영 → `push_changes`. 파일 변경은 2초 모은다
- 수정 시각은 파일의 수정 시각을 쓴다. 앱이 꺼져 있거나 오프라인일 때 고친 것도 제 순서로 합친다
- 처음 연결: `backup/`에 볼트를 복사한 뒤 병합
- 볼트는 `<userData>/vaults/`에 자동으로 만든다. 첫 로그인은 쓰던 볼트를 이어 쓰고, 다른 계정으로 로그인하면 새 볼트를 만든다 (계정은 이메일로 구분)
- 계정 하나는 PC마다 볼트 하나와 동기화한다. Settings에서 다른 폴더로 바꾸면 확인할 때까지 멈춘다
- 볼트가 비거나 항목의 80% 이상(5개 이상)이 한꺼번에 사라지면 삭제로 보지 않고 되살린다. 로드맵 파일이 3개 이상 있다가 모두 사라져도 같다
- 다른 기기에서 지운 로드맵 파일은 이 기기에서도 지운다

## 작업

- [x] Supabase 스키마, RLS, push/pull RPC 작성
- [x] Supabase Auth Google 로그인 구현
- [x] md ↔ row 변환, HLC 병합 로직 구현
- [x] outbox push, pull, Realtime 구독 구현
- [x] Supabase 서울 리전으로 이전, 이메일 가입 끄기
- [x] 회원 탈퇴 API·버튼 구현 (계정·데이터 전부 삭제)
- [x] 개인정보처리방침, 이용약관 작성
- [x] electron-builder 설치 파일 빌드, GitHub Releases 배포
- [x] 로드맵 파일(`files`) 동기화
- [ ] 동기화 상태 UI 추가, 기기 2대 충돌 테스트

나중에: 모바일 앱, 구글 캘린더, 원격 MCP
