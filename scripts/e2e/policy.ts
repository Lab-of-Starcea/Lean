// 정답 사실마다 Lean Extract 결정상 저장 대상인지 정한다. LABELING.md 결정 2 (2026-12-01 사용자 결정).
//
//   pnpm policy:e2e [--cases dev|holdout|...] [--model claude-opus-5-5] [--concurrency auto] [--force]
//
// 결과는 케이스의 policy 필드에 남는다. excluded인 필수 사실은 score:e2e가 점수에서 빼고 따로 센다.
import { readFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { formatExpected, formatPoint, parsePolicy, policySystem } from "../../src/e2e/label.ts";
import { concurrencyOf, isFatalLlmError } from "../core/llm.ts";
import { BOT, GOLDEN_DIR, ROOT, callClaude, historyFor, loadCases, pool, saveCase, selectCases } from "./common.ts";

const { values: args } = parseArgs({
  options: {
    cases: { type: "string" },
    model: { type: "string", default: "claude-opus-5-5" },
    concurrency: { type: "string", default: "auto" },
    force: { type: "boolean", default: false }
  }
});
const system = policySystem(readFileSync(path.join(ROOT, "src/modules/extract/LABELING.md"), "utf8"));
const todo = selectCases(loadCases(), args.cases).filter((c) => c.expected.required.length + c.expected.allowed.length + c.expected.stale.length > 0 && (args.force || !c.policy));
console.log(`대상 ${todo.length}개`);
const tally = { store: 0, excluded: 0, borderline: 0 };
const decisions = new Map<string, number>();
let failed = 0;
await pool(todo, concurrencyOf(args.concurrency), async (c) => {
  const ids = new Set([...c.expected.required, ...c.expected.allowed, ...c.expected.stale].map((f) => f.id));
  const user = `${formatPoint(c, historyFor(c).text, BOT)}\n\n## 정답 사실\n\n${formatExpected(c.expected)}\n\n사실마다 저장 대상인지 JSON으로 내라.`;
  try {
    let parsed = null;
    for (let attempt = 0; attempt < 2 && !parsed; attempt++) {
      const r = await callClaude({ model: args.model!, system, user, maxTokens: 8000, thinking: true });
      parsed = parsePolicy(r.text, ids);
    }
    if (!parsed) return void (failed++, console.log(`  ${c.id}: 파싱 실패`));
    saveCase(GOLDEN_DIR, { ...c, policy: { model: args.model!, facts: Object.fromEntries(parsed) } });
    for (const f of c.expected.required) {
      const p = parsed.get(f.id)!;
      tally[p.verdict]++;
      if (p.verdict === "excluded") decisions.set(p.decision ?? "?", (decisions.get(p.decision ?? "?") ?? 0) + 1);
    }
  } catch (error) {
    if (isFatalLlmError(error)) throw error;
    failed++;
    console.log(`  ${c.id}: 실패 ${String(error).slice(0, 200)}`);
  }
});
console.log(`완료. 필수 사실: 저장 대상 ${tally.store}, 결정상 제외 ${tally.excluded}, 애매 ${tally.borderline}. 실패 ${failed}`);
console.log(`제외 결정별: ${[...decisions].sort().map(([d, n]) => `결정 ${d} ${n}개`).join(", ")}`);
