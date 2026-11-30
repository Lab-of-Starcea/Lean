// 사람이 볼 케이스 목록을 만든다. LABELING.md "라벨 만드는 법" 5.
//
//   pnpm review-queue:recall [--random 10] [--seed 20261130]
//
// holdout에서 (1) 두 라벨러가 갈린 것, (2) 경계 기억이 정답에 든 것, (3) 나머지 중 무작위 random개.
// 출력: data/golden/recall-review.json. 이미 있으면 멈춘다 (무작위 표본을 바꾸지 않으려고).
import { existsSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { seededRandom, shuffle } from "../../src/modules/extract/windows.ts";
import { REVIEW_FILE, loadCases, loadSplit } from "./common.ts";

const { values: args } = parseArgs({ options: { random: { type: "string", default: "10" }, seed: { type: "string", default: "20261130" } } });
const file = REVIEW_FILE;
if (existsSync(file)) throw new Error(`${file}가 이미 있습니다.`);
const holdout = new Set(loadSplit().holdout);
const cases = loadCases().filter((g) => holdout.has(g.id));
const reasons = new Map<string, string[]>();
const add = (id: string, r: string) => reasons.set(id, [...(reasons.get(id) ?? []), r]);
for (const g of cases) {
  if (g.labels?.agreed === false) add(g.id, "disagreed");
  // 경계 기억이 보이기만 하는 게 아니라 정답(필수나 허용)에 든 케이스만. 보이기만 하는 것까지 넣으면 holdout 절반이 넘는다 (2026-11-30)
  const used = new Set([...g.expected.required.flat(), ...g.expected.allowed]);
  if (g.input.memories.some((m) => m.category === "boundary" && used.has(m.id))) add(g.id, "boundary");
}
const rest = shuffle(cases.filter((g) => !reasons.has(g.id)).map((g) => g.id), seededRandom(Number(args.seed)));
for (const id of rest.slice(0, Number(args.random))) add(id, "random");
const items = [...reasons].sort(([a], [b]) => a.localeCompare(b)).map(([id, r]) => ({ id, reasons: r }));
writeFileSync(file, JSON.stringify({ createdAt: new Date().toISOString(), items }, null, 2) + "\n");
const count = (r: string) => items.filter((x) => x.reasons.includes(r)).length;
console.log(`검토 대상 ${items.length}개: 갈림 ${count("disagreed")}, 경계 ${count("boundary")}, 무작위 ${count("random")} → ${file}`);
console.log("검토 화면: pnpm review-app:recall → http://localhost:4173/recall");
