// Lean Recall 골든셋 형식 검증과 라벨 진행률.  pnpm validate:recall
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { expectedErrors } from "../../src/modules/recall/score.ts";
import { SPLIT_FILE, loadCases, loadSplit } from "./common.ts";

const cases = loadCases();
let bad = 0;
for (const g of cases) {
  const errors = expectedErrors(g);
  if (!["draft", "consensus", "model-review", "human"].includes(g.labeledBy)) errors.push(`labeledBy 값 이상: ${String(g.labeledBy)}`);
  if (g.input.messages.at(-1)?.id !== g.source.messageId) errors.push("마지막 메시지가 시점 메시지가 아님");
  if (errors.length) {
    bad++;
    console.log(`${g.id}: ${errors.join("; ")}`);
  }
}
const count = (pred: (g: (typeof cases)[number]) => boolean) => cases.filter(pred).length;
console.log(`케이스 ${cases.length}개, 형식 오류 ${bad}개`);
console.log(`라벨: A ${count((g) => !!g.labels?.a)}, B ${count((g) => !!g.labels?.b)}, 합의 ${count((g) => g.labels?.agreed === true)}, 판정 ${count((g) => !!g.labels?.adjudication)}`);
console.log(`labeledBy: draft ${count((g) => g.labeledBy === "draft")}, consensus ${count((g) => g.labeledBy === "consensus")}, model-review ${count((g) => g.labeledBy === "model-review")}, human ${count((g) => g.labeledBy === "human")}`);
console.log(`필수 있는 시점 ${count((g) => g.expected.required.length > 0)}, 빈 시점 ${count((g) => g.expected.required.length === 0)}, 필수 묶음 ${cases.reduce((s, g) => s + g.expected.required.length, 0)}`);
const splitNow = existsSync(SPLIT_FILE) ? loadSplit() : undefined;
for (const name of ["holdout", "holdout2"] as const) {
  const inSplit = new Set(splitNow?.[name] ?? []);
  const reviewed = cases.filter((g) => g.labels?.review && inSplit.has(g.id));
  if (!reviewed.length) continue;
  const queueFile = path.join(path.dirname(SPLIT_FILE), name === "holdout" ? "recall-review.json" : `recall-review-${name}.json`);
  const queue = existsSync(queueFile) ? (JSON.parse(readFileSync(queueFile, "utf8")) as { items: Array<{ id: string; reasons: string[] }> }).items : [];
  const randomIds = new Set(queue.filter((x) => x.reasons.includes("random")).map((x) => x.id));
  const random = reviewed.filter((g) => randomIds.has(g.id));
  console.log(`${name} 사람 검토 ${reviewed.length}개 중 고친 것 ${reviewed.filter((g) => g.labels!.review!.changed).length}개. 무작위 표본 합의 라벨 정확도 ${random.filter((g) => !g.labels!.review!.changed).length}/${random.length}`);
}
const mr = cases.filter((g) => g.labels?.modelReview);
if (mr.length) console.log(`모델 검토 ${mr.length}개 중 바꾼 것 ${mr.filter((g) => g.labels!.modelReview!.changed).length}개, 필수를 바꾼 것 ${mr.filter((g) => g.labels!.modelReview!.requiredChanged).length}개`);
if (existsSync(SPLIT_FILE)) {
  const split = loadSplit();
  console.log(`분할: dev ${split.dev.length}, holdout ${split.holdout.length}${split.holdout2 ? `, holdout2 ${split.holdout2.length}` : ""}`);
}
