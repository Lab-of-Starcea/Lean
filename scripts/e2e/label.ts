// 골든셋 정답 사실 달기. SPEC.md "골든셋", LABELING.md.
//
//   pnpm label:e2e --stage a [--pool]      라벨러 A (후보 pool이나 골든셋)
//   pnpm label:e2e --stage b               라벨러 B (골든셋)
//   pnpm label:e2e --stage judge           A와 B를 합쳐 최종 목록 → labeledBy "consensus"
//   공통: [--model claude-opus-5-5] [--cases dev|holdout|e2e-001,...] [--concurrency auto] [--force]
//
// 이미 단 단계는 건너뛴다(--force면 다시). labeledBy "model-review", "human" 케이스는 건드리지 않는다.
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { formatLabel, formatPoint, judgeSystem, labelerSystem, parseFacts } from "../../src/e2e/label.ts";
import type { E2ECase, E2EExpected } from "../../src/e2e/types.ts";
import { concurrencyOf, isFatalLlmError } from "../core/llm.ts";
import { BOT, GOLDEN_DIR, LABELING_FILE, POOL_DIR, callClaude, historyFor, historyIds, loadCases, pool, saveCase, selectCases } from "./common.ts";

const { values: args } = parseArgs({
  options: {
    stage: { type: "string" },
    pool: { type: "boolean", default: false },
    model: { type: "string", default: "claude-opus-5-5" },
    cases: { type: "string" },
    concurrency: { type: "string", default: "auto" },
    force: { type: "boolean", default: false }
  }
});
const stage = args.stage;
if (stage !== "a" && stage !== "b" && stage !== "judge") throw new Error("--stage a|b|judge");
const dir = args.pool ? POOL_DIR : GOLDEN_DIR;
const labeling = readFileSync(LABELING_FILE, "utf8");
const all = args.pool ? loadCases(dir) : selectCases(loadCases(dir), args.cases);
const show = (e: E2EExpected) => `필수 ${e.required.length}, 허용 ${e.allowed.length}, 옛 사실 ${e.stale.length}`;

async function ask(system: string, user: string, c: E2ECase) {
  const valid = historyIds(c);
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await callClaude({ model: args.model!, system, user, maxTokens: 16000, thinking: true });
    const parsed = parseFacts(r.text, valid);
    if (parsed) return parsed;
  }
  return null;
}

const todo = all.filter((c) => {
  if (c.labeledBy === "human" || c.labeledBy === "model-review") return false;
  if (stage === "a") return args.force || !c.labels?.a;
  if (stage === "b") return args.force || !c.labels?.b;
  return !!c.labels?.a && !!c.labels?.b && (args.force || c.labeledBy === "draft");
});
console.log(`${stage}: 대상 ${todo.length}개`);
let agreed = 0, judged = 0, failed = 0;

await pool(todo, concurrencyOf(args.concurrency), async (c) => {
  try {
    const point = formatPoint(c, historyFor(c).text, BOT);
    if (stage === "a" || stage === "b") {
      const res = await ask(labelerSystem(stage, labeling), `${point}\n\n정답 사실을 JSON으로 내라.`, c);
      if (!res) return void (failed++, console.log(`  ${c.id}: 파싱 실패`));
      const next: E2ECase = { ...c, labels: { ...c.labels, [stage]: { labeler: stage, model: args.model!, expected: res.expected, notes: res.notes } } };
      // A만 있을 때는 A를 초안 정답으로 둔다 (고르기에 쓴다).
      if (stage === "a" && c.labeledBy === "draft") next.expected = res.expected;
      saveCase(dir, next);
      console.log(`  ${c.id} ${stage}: ${show(res.expected)}`);
      return;
    }
    const user = `${point}\n\n${formatLabel("A", c.labels!.a!.expected, c.labels!.a!.notes)}\n\n${formatLabel("B", c.labels!.b!.expected, c.labels!.b!.notes)}\n\n최종 사실 목록을 JSON으로 내라.`;
    const res = await ask(judgeSystem(labeling), user, c);
    if (!res) return void (failed++, console.log(`  ${c.id}: 판정 파싱 실패`));
    const ok = res.agreed ?? false;
    saveCase(dir, { ...c, expected: res.expected, labels: { ...c.labels, judge: { labeler: "judge", model: args.model!, expected: res.expected, notes: res.notes, agreed: ok } }, labeledBy: "consensus" });
    if (ok) agreed++;
    else judged++;
    console.log(`  ${c.id} 판정 (${ok ? "합의" : "갈림"}): ${show(res.expected)}`);
  } catch (error) {
    if (isFatalLlmError(error)) throw error;
    failed++;
    console.log(`  ${c.id}: 실패 ${String(error).slice(0, 200)}`);
  }
});
console.log(stage === "judge" ? `완료. 합의 ${agreed}, 갈림 ${judged}, 실패 ${failed}` : `완료. 실패 ${failed}`);
