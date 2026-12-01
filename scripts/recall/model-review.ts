// 모델 검토자가 Lean Recall 골든셋의 합의 라벨(초안)을 검토하고, 사람 검토 결과와 비교한다 (scripts/core/model-review.ts).
//
//   pnpm model-review:recall [--cases holdout|holdout2|rc-001,...] [--reviewed] [--apply]   (LLM_BACKEND=claude-cli, RECALL_SET=stress면 큰 저장소 시험)
//   --apply: 검토 결과를 골든셋에 반영한다. expected를 검토자 최종으로, labels.modelReview에 이전 라벨을 남기고 labeledBy "model-review".
//            사람이 이미 본 케이스(labeledBy "human")는 건드리지 않는다. 사람은 필수를 바꾼 케이스만 본다 (review-queue:recall --model-review).
//   --reviewed: 사람이 이미 검토한 케이스(labels.review)만. 초안은 사람이 보기 전 라벨(labels.review.before), 없으면 지금 expected.
//
// 검토자는 사람 최종 라벨을 보지 않는다. 결과는 data/runs/model-review/recall/<모델>/<id>.json, 이미 있으면 건너뛴다.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { parseLabel } from "../../src/modules/recall/label.ts";
import { formatRecallInput } from "../../src/modules/recall/lean.ts";
import type { RecallExpected } from "../../src/modules/recall/types.ts";
import { concurrencyOf } from "../core/llm.ts";
import { REVIEW_EFFORT, REVIEW_MODEL, markdownSections, reviewDir, reviewerSystem } from "../core/model-review.ts";
import { GOLDEN_DIR, RECALL_SET, ROOT, callClaude, loadCases, pool, selectCases } from "./common.ts";

const { values: args } = parseArgs({ options: { cases: { type: "string" }, reviewed: { type: "boolean", default: false }, apply: { type: "boolean", default: false }, concurrency: { type: "string", default: "auto" } } });
const dir = reviewDir(RECALL_SET === "stress" ? "recall-stress" : "recall");
mkdirSync(dir, { recursive: true });
const show = (e: RecallExpected) => `필수 묶음: ${e.required.map((g) => `[${g.join(", ")}]`).join(" ") || "없음"}\n허용: ${e.allowed.join(", ") || "없음"}`;

const SYSTEM = reviewerSystem({
  module: "Lean Recall(기억 검색)",
  task: "모델 라벨러 두 명이 합의한 초안 라벨을 보고, 틀린 것만 고쳐서 최종 라벨을 낸다. 맞으면 그대로 낸다.",
  labeling: readFileSync(path.join(ROOT, "src/modules/recall/LABELING.md"), "utf8"),
  spec: markdownSections("src/modules/recall/SPEC.md", ["정답"]),
  output: `JSON만 낸다. 최종 라벨 전체를 낸다(고치지 않은 부분도). required는 묶음(같은 사실을 담은 기억 id들)의 목록, allowed는 id 목록. 나머지는 무관이다.
{"required": [{"ids": ["r3"], "why": "필수인 이유 한 줄"}, {"ids": ["r7", "r9"], "why": "..."}], "allowed": ["r1"], "notes": "초안에서 고친 점 요약. 그대로면 빈 문자열"}`
});

let cases = selectCases(loadCases(), args.cases);
if (args.reviewed) cases = cases.filter((g) => g.labels?.review);
const draftOf = (g: (typeof cases)[number]) => (g.labels?.review?.before as RecallExpected | undefined) ?? g.expected;
const todo = cases.filter((g) => !existsSync(path.join(dir, `${g.id}.json`)));
console.log(`Recall 대상 ${cases.length}개, 검토자 ${REVIEW_MODEL} 남은 것 ${todo.length}개`);
let failed = 0;
await pool(todo, concurrencyOf(args.concurrency), async (g) => {
  const user = `${formatRecallInput(g.input)}\n\n## 초안 라벨\n${show(draftOf(g))}\n\n틀린 것만 고쳐서 최종 라벨을 JSON으로 내라.`;
  const visible = new Set(g.input.memories.map((m) => m.id));
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await callClaude({ model: REVIEW_MODEL, effort: REVIEW_EFFORT, system: SYSTEM, user, maxTokens: 16000, thinking: true });
    const parsed = parseLabel(r.text, visible);
    if (parsed) {
      writeFileSync(path.join(dir, `${g.id}.json`), JSON.stringify({ id: g.id, model: REVIEW_MODEL, draft: draftOf(g), expected: parsed.expected, notes: parsed.notes, reasons: parsed.reasons }, null, 2) + "\n");
      return;
    }
  }
  failed++;
  console.log(`  ${g.id}: 파싱 실패`);
});

// 비교: 초안 대비 바꾼 수, 사람 최종과 같은 수, 바꾼 유형
const key = (e: RecallExpected) => JSON.stringify({ r: e.required.map((x) => [...x].sort()).sort(), a: [...e.allowed].sort() });
const kinds = new Map<string, number>();
const bump = (k: string, n = 1) => n > 0 && kinds.set(k, (kinds.get(k) ?? 0) + n);
let changed = 0, sameAsFinal = 0, done = 0;
for (const g of cases) {
  const file = path.join(dir, `${g.id}.json`);
  if (!existsSync(file)) continue;
  done++;
  const r = JSON.parse(readFileSync(file, "utf8")) as { draft: RecallExpected; expected: RecallExpected };
  if (key(r.expected) !== key(r.draft)) changed++;
  if (key(r.expected) === key(g.expected)) sameAsFinal++;
  const req = (e: RecallExpected) => new Set(e.required.flat());
  const dR = req(r.draft), mR = req(r.expected), dA = new Set(r.draft.allowed), mA = new Set(r.expected.allowed);
  const has = (s: Set<string>, id: string) => s.has(id);
  for (const id of mR) if (!has(dR, id)) bump(has(dA, id) ? "허용→필수" : "무관→필수");
  for (const id of dR) if (!has(mR, id)) bump(has(mA, id) ? "필수→허용" : "필수→무관");
  for (const id of mA) if (!has(dA, id) && !has(dR, id)) bump("무관→허용");
  for (const id of dA) if (!has(mA, id) && !has(mR, id)) bump("허용→무관");
}
console.log(`실패 ${failed}, 결과 ${done}개`);
console.log(`초안을 바꾼 케이스 ${changed}/${done}, 최종이 사람 최종과 같은 케이스 ${sameAsFinal}/${done}`);
console.log(`바꾼 기억 유형: ${[...kinds].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(", ") || "없음"}`);

if (args.apply) {
  const reqKey = (e: RecallExpected) => JSON.stringify(e.required.map((x) => [...x].sort()).sort());
  let applied = 0, reqChanged = 0, skippedHuman = 0;
  for (const g of cases) {
    const file = path.join(dir, `${g.id}.json`);
    if (!existsSync(file)) continue;
    if (g.labeledBy === "human") { skippedHuman++; continue; }
    const r = JSON.parse(readFileSync(file, "utf8")) as { expected: RecallExpected; notes?: string };
    const before = g.labels?.modelReview?.before ?? g.expected;
    const requiredChanged = reqKey(before) !== reqKey(r.expected);
    if (requiredChanged) reqChanged++;
    const next = {
      ...g,
      expected: r.expected,
      labeledBy: "model-review" as const,
      labels: { ...g.labels, modelReview: { model: REVIEW_MODEL, before, changed: key(before) !== key(r.expected), requiredChanged, notes: r.notes ?? "", reviewedAt: new Date().toISOString() } }
    };
    writeFileSync(path.join(GOLDEN_DIR, `${g.id}.json`), JSON.stringify(next, null, 2) + "\n");
    applied++;
  }
  console.log(`반영 ${applied}개 (필수를 바꾼 것 ${reqChanged}개), 사람이 본 케이스 건너뜀 ${skippedHuman}개 → ${GOLDEN_DIR}`);
}
