// 사람이 볼 케이스 목록을 만든다. LABELING.md "라벨 만드는 법" 5.
//
//   pnpm review-queue:recall [--random 10] [--seed 20261130] [--split holdout|holdout2] [--model-review]
//   --model-review: 모델 검토자가 필수 묶음을 바꾼 케이스만 (CLAUDE.md "모델 검토"). 갈림, 경계, 무작위는 넣지 않는다.
//
// 그 분할(기본 holdout)에서 (1) 두 라벨러가 갈린 것, (2) 경계 기억이 필수인 것, (3) 나머지 중 무작위 random개.
// 출력: data/golden/recall-review.json (holdout2면 recall-review-holdout2.json). 이미 있으면 멈춘다 (무작위 표본을 바꾸지 않으려고).
import { existsSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { seededRandom, shuffle } from "../../src/modules/extract/windows.ts";
import { loadCases, loadSplit, reviewFileFor } from "./common.ts";

const { values: args } = parseArgs({ options: { random: { type: "string", default: "10" }, seed: { type: "string", default: "20261130" }, split: { type: "string", default: "holdout" }, "model-review": { type: "boolean", default: false } } });
const splitName = args.split as "holdout" | "holdout2";
if (splitName !== "holdout" && splitName !== "holdout2") throw new Error("--split holdout|holdout2");
const file = reviewFileFor(splitName);
if (existsSync(file)) throw new Error(`${file}가 이미 있습니다.`);
const holdout = new Set(loadSplit()[splitName] ?? []);
const cases = loadCases().filter((g) => holdout.has(g.id));
const reasons = new Map<string, string[]>();
const add = (id: string, r: string) => reasons.set(id, [...(reasons.get(id) ?? []), r]);
if (args["model-review"]) {
  for (const g of cases) if (g.labels?.modelReview?.requiredChanged) add(g.id, "model-required");
}
for (const g of args["model-review"] ? [] : cases) {
  if (g.labels?.agreed === false) add(g.id, "disagreed");
  // 경계 기억이 필수인 케이스만. 보이거나 허용에 든 것까지 넣으면 holdout 절반 가까이가 된다 (2026-11-30)
  const used = new Set(g.expected.required.flat());
  if (g.input.memories.some((m) => m.category === "boundary" && used.has(m.id))) add(g.id, "boundary");
}
const rest = args["model-review"] ? [] : shuffle(cases.filter((g) => !reasons.has(g.id)).map((g) => g.id), seededRandom(Number(args.seed)));
for (const id of rest.slice(0, Number(args.random))) add(id, "random");
const items = [...reasons].sort(([a], [b]) => a.localeCompare(b)).map(([id, r]) => ({ id, reasons: r }));
writeFileSync(file, JSON.stringify({ createdAt: new Date().toISOString(), items }, null, 2) + "\n");
const count = (r: string) => items.filter((x) => x.reasons.includes(r)).length;
if (args["model-review"]) console.log(`모델 검토 ${cases.filter((g) => g.labels?.modelReview).length}개 중 필수를 바꾼 것 ${count("model-required")}개`);
console.log(`검토 대상 ${items.length}개: 갈림 ${count("disagreed")}, 경계 ${count("boundary")}, 무작위 ${count("random")} → ${file}`);
console.log(`검토 화면: ${splitName === "holdout" ? "" : `RECALL_REVIEW_SPLIT=${splitName} `}pnpm review-app:recall → http://localhost:4173/recall`);
