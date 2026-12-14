import type { Item } from './model.js';
import { parseLine } from './parse/line.js';

/**
 * 항목 메모: 항목 바로 아래 더 들여쓴, 목록이 아닌 줄들 (docs/vault-format.md).
 * 빈 줄에서 끝난다. 목록·코드 블록으로 읽힐 줄은 앞에 `\`를 붙여 쓴다.
 */

const width = (indent: string) => indent.replace(/\t/g, '    ').length;
const indentOf = (l: string) => /^\s*/.exec(l)![0];
export const isDeeper = (l: string, indent: string) => l.trim() !== '' && width(indentOf(l)) > width(indent);

/** 메모 줄로 쓰면 다른 것으로 읽히는 시작 (목록 기호, 코드 블록) */
const RISKY = /^(?:[-*+](?:\s|$)|```|~~~)/;

/** lines[from]부터 이어지는 indent 항목의 메모 줄 수 */
export function memoLength(lines: readonly string[], from: number, indent: string): number {
  let n = 0;
  while (from + n < lines.length) {
    const l = lines[from + n]!;
    if (!isDeeper(l, indent) || parseLine(l)) break;
    n++;
  }
  return n;
}

/** 메모 줄 → 글 (공통 들여쓰기와 `\` 표시를 뗀다) */
export function memoText(memoLines: readonly string[]): string | undefined {
  if (!memoLines.length) return undefined;
  const cut = Math.min(...memoLines.map((l) => indentOf(l).length));
  return memoLines.map((l) => l.slice(cut).trimEnd().replace(/^\\(?=[-*+](?:\s|$)|```|~~~)/, '')).join('\n');
}

/** 항목의 메모 (없으면 undefined) */
export function readMemo(lines: readonly string[], item: Pick<Item, 'line' | 'indent'>): string | undefined {
  const n = memoLength(lines, item.line + 1, item.indent);
  return memoText(lines.slice(item.line + 1, item.line + 1 + n));
}

/** 글 → 메모 줄. 빈 줄은 뺀다 (빈 줄에서 메모가 끝나므로) */
export function memoLines(memo: string | null | undefined, itemIndent: string): string[] {
  if (!memo) return [];
  const pad = `${itemIndent}  `;
  return memo
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => pad + (RISKY.test(l) ? `\\${l}` : l));
}

/** 메모를 정리한 값 (저장·비교용). 비면 null */
export function normalizeMemo(memo: string | null | undefined): string | null {
  return memoText(memoLines(memo, '')) ?? null;
}
