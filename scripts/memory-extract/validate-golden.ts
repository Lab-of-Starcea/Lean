// 골든셋 형식 검증과 현황 요약.
// 사용: pnpm validate:memory-extract
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadGoldenDir, validateGoldenCase } from "../../src/modules/memory-extract/golden.ts";

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../data/golden/memory-extract");
const cases = loadGoldenDir(dir);

let bad = 0;
let expected = 0;
let mustNot = 0;
let empty = 0;
let human = 0;
for (const { file, golden } of cases) {
  const errors = validateGoldenCase(golden);
  if (errors.length > 0) {
    bad++;
    console.log(`✗ ${file}\n  - ${errors.join("\n  - ")}`);
  }
  expected += golden.expected.length;
  mustNot += golden.mustNot.length;
  if (golden.expected.length === 0) empty++;
  if (golden.labeledBy === "human") human++;
}
console.log(
  `${cases.length}개 중 오류 ${bad}개 | expected ${expected}개 (빈 구간 ${empty}개) | mustNot ${mustNot}개 | 검토 완료 ${human}/${cases.length}`
);
process.exitCode = bad > 0 ? 1 : 0;
