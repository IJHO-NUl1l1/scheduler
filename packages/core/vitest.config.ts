import { defineConfig } from 'vitest/config';

// 임시 볼트에 파일을 많이 쓰는 테스트가 있어서, PC가 바쁠 때(백신 검사 등) 기본 5초를 넘기기도 한다
export default defineConfig({ test: { testTimeout: 20_000 } });
