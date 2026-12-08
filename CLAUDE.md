# Scheduler

md 파일 기반 설치형 플래너. 계획은 [docs/PLAN.md](docs/PLAN.md), 파일 형식은 [docs/vault-format.md](docs/vault-format.md), MCP 도구는 [docs/mcp-tools.md](docs/mcp-tools.md), 동기화(Supabase)는 [docs/sync.md](docs/sync.md).

`plan.md`는 웹 Claude와의 브레인스토밍 원문이다. 참고만 하고 기준으로 삼지 않는다.

## 구조

- `packages/core` — md 파싱·쓰기·조회. 앱과 MCP 서버가 공유. Electron 의존 금지.
- `packages/mcp-server` — stdio MCP 서버. 파일 접근은 core를 통해서만.
- `apps/desktop` — Electron(main / preload / renderer).
- `vault-template` — 새 볼트의 초기 파일.
- `supabase` — 동기화 서버의 표·RLS·함수 (SQL 마이그레이션). 테스트는 Docker 없이 PGlite로 실행.
- `site` — 처리방침·약관 웹페이지. 푸시하면 GitHub Pages에 자동 반영. 저장하거나 외부로 보내는 정보가 바뀌면 `site/privacy.md`도 고친다.

## 명령

- `pnpm install` / `pnpm build` / `pnpm test` / `pnpm typecheck` (루트에서 전체)
- mcp-server 테스트는 core의 `dist`를 쓰므로 core를 먼저 빌드 (`pnpm test`는 자동으로 함)
- MCP 실제 실행 확인: `node packages/mcp-server/scripts/smoke.mjs <볼트 경로>`
- 앱: 루트에서 `pnpm dev` (core 빌드 후 개발 모드) / `pnpm start` (빌드 후 실행). 개별로는 `pnpm --filter @scheduler/desktop dev`. 개발 실행은 이름이 `Scheduler Dev`라 설치본과 데이터 폴더(`%APPDATA%\Scheduler Dev`)·실행 잠금·로그인이 따로다 (설치본이 떠 있어도 같이 뜬다)
- 앱 화면 확인(개발용 환경 변수): `PLANNER_VAULT=<볼트>` 저장 설정 대신 이 볼트 사용, `SCHEDULER_SCREENSHOT=<png>` 캡처 후 종료, `SCHEDULER_SCREENSHOT_PRE=<js>` 로드 직후 실행, `SCHEDULER_SCREENSHOT_DELAY`, `SCHEDULER_SCREENSHOT_SCROLL`. `SCHEDULER_USER_DATA=<폴더>` 별도 데이터 폴더(실행 중인 앱과 안 겹치게). `SCHEDULER_WINDOW=1920x1080` 창 크기(자동 확대 확인). 캡처 실행은 창을 띄우지 않고 오프스크린으로 그린다. `ELECTRON_RUN_AS_NODE`는 지우고 실행
- 앱 아이콘: `pnpm icon` (= `apps/desktop/scripts/make-icon.py`, Pillow). 그림은 이 스크립트에서만 바꾼다. 창·작업 표시줄·트레이(`resources/`)와 설치 파일 exe·바로가기·탐색기(`build/icon.ico`, desktop package.json `build` 설정)가 모두 이 결과물을 쓴다. 개발 실행(`pnpm dev`)은 node_modules의 electron.exe라 탐색기 아이콘은 설치본에서만 바뀐다
- desktop 테스트: `pnpm --filter @scheduler/desktop test` (대시보드 격자 계산)
- 배포: 앱 버전은 `apps/desktop/package.json`의 `version` 하나로 관리한다 (고침 1.0.1 / 기능 1.1.0 / 크게 바뀜 2.0.0). 버전을 올려 커밋하고 같은 이름의 태그(`v1.0.1`)를 푸시하면 GitHub Actions(`.github/workflows/release.yml`)가 설치 파일을 만들어 Releases에 올리고, 설치된 앱은 자동으로 업데이트된다. 이 PC에서만 만들어 보기: `pnpm --filter @scheduler/desktop dist` → `apps/desktop/release/`
- 동기화 DB 변경: `supabase/migrations/`에 새 파일 추가 → `pnpm --filter @scheduler/supabase test` → `npx supabase db push --remote` (실제 서버에 적용됨). 이미 적용한 마이그레이션 파일은 고치지 않는다
- renderer는 `@scheduler/core/pure`만 import (node 모듈 없는 순수 함수)

## 규칙

- TypeScript strict, pnpm 워크스페이스.
- md 형식을 바꾸면 `docs/vault-format.md`를 먼저 고치고 core 테스트를 맞춘다.
- md 쓰기는 줄 단위 수정 + 원자적 쓰기. 모르는 내용은 보존.
- renderer에서 Node 직접 접근 금지. preload의 contextBridge로만 노출.
- 이 저장소(코드)와 개인 볼트(데이터)는 별개다. 개인 일정 데이터를 커밋하지 않는다.
- 채팅 시스템 프롬프트(`apps/desktop/src/main/claude.ts`)에 바뀌는 값을 넣지 않는다. 프롬프트 캐시가 깨진다 (docs/token-strategy.md).
