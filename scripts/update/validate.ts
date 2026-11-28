// Lean Update 골든셋 형식 검증과 검토 진행률.  pnpm validate:update
import { formatErrors } from "../../src/modules/update/score.ts";
import { loadGoldenUpdateDir, loadSplit } from "./common.ts";

const cases = loadGoldenUpdateDir();
let bad = 0;
for (const g of cases) {
  const errors = g.expected.length ? formatErrors(g, { decisions: g.expected }) : [];
  if (g.labeledBy !== "draft" && g.labeledBy !== "human") errors.push(`labeledBy 값 이상: ${String(g.labeledBy)}`);
  if (g.labeledBy === "human" && g.expected.length === 0) errors.push("사람 검토인데 정답이 비어 있음");
  if (errors.length) {
    bad++;
    console.log(`${g.id}: ${errors.join("; ")}`);
  }
}
const split = loadSplit();
const human = new Set(cases.filter((g) => g.labeledBy === "human").map((g) => g.id));
const counts: Record<string, number> = {};
for (const g of cases) for (const e of g.expected) counts[e.action] = (counts[e.action] ?? 0) + 1;
console.log(`케이스 ${cases.length}개, 형식 오류 ${bad}개, 정답 초안 있음 ${cases.filter((g) => g.expected.length).length}개`);
console.log(`사람 검토: dev ${split.dev.filter((id) => human.has(id)).length}/${split.dev.length}, holdout ${split.holdout.filter((id) => human.has(id)).length}/${split.holdout.length}`);
console.log(`정답 분포: ${Object.entries(counts).map(([a, n]) => `${a} ${n}`).join(", ")}`);
