// 골든셋 라벨 달기. LABELING.md "라벨 만드는 법".
//
//   pnpm label:recall --stage a [--pool]          라벨러 A (후보 pool이나 골든셋)
//   pnpm label:recall --stage b                   라벨러 B (골든셋)
//   pnpm label:recall --stage judge               A와 B 비교, 합의면 합치고 갈리면 판정 모델 → labeledBy "consensus"
//   공통: [--model claude-opus-5-5] [--cases dev|holdout|rc-001,...] [--concurrency auto] [--force]
//
// 이미 단 단계는 건너뛴다(--force면 다시). labeledBy "human" 케이스는 건드리지 않는다.
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { disagreements, mergeAgreed, parseLabel } from "../../src/modules/recall/label.ts";
import { formatRecallInput } from "../../src/modules/recall/lean.ts";
import { judgeSystem, labelerSystem } from "../../src/modules/recall/prompts/labeler.ts";
import { expectedErrors } from "../../src/modules/recall/score.ts";
import type { GoldenRecallCase, RecallExpected } from "../../src/modules/recall/types.ts";
import { concurrencyOf, isFatalLlmError } from "../core/llm.ts";
import { GOLDEN_DIR, POOL_DIR, ROOT, callClaude, loadCases, pool, selectCases } from "./common.ts";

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
const labeling = readFileSync(path.join(ROOT, "src/modules/recall/LABELING.md"), "utf8");
const all = args.pool ? loadCases(dir) : selectCases(loadCases(dir), args.cases);
const save = (g: GoldenRecallCase) => writeFileSync(path.join(dir, `${g.id}.json`), JSON.stringify(g, null, 2) + "\n");
const show = (e: RecallExpected) => `필수 ${e.required.map((g) => g.join("/")).join(", ") || "없음"} | 허용 ${e.allowed.join(", ") || "없음"}`;

async function ask(system: string, user: string, g: GoldenRecallCase) {
  const visible = new Set(g.input.memories.map((m) => m.id));
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await callClaude({ model: args.model!, system, user, maxTokens: 16000, thinking: true });
    const parsed = parseLabel(r.text, visible);
    if (parsed) return parsed;
  }
  return null;
}

const todo = all.filter((g) => {
  if (g.labeledBy === "human") return false;
  if (stage === "a") return args.force || !g.labels?.a;
  if (stage === "b") return args.force || !g.labels?.b;
  return !!g.labels?.a && !!g.labels?.b && (args.force || g.labeledBy === "draft");
});
console.log(`${stage}: 대상 ${todo.length}개`);
let agreed = 0, judged = 0, failed = 0;

await pool(todo, concurrencyOf(args.concurrency), async (g) => {
  try {
    const input = formatRecallInput(g.input);
    if (stage === "a" || stage === "b") {
      const res = await ask(labelerSystem(stage, labeling), `${input}\n\n정답을 JSON으로 내라.`, g);
      if (!res) return void (failed++, console.log(`  ${g.id}: 파싱 실패`));
      const label = { labeler: stage, model: args.model!, expected: res.expected, notes: [res.notes, ...Object.entries(res.reasons).map(([k, v]) => `${k}: ${v}`)].filter(Boolean).join(" / ") };
      const next: GoldenRecallCase = { ...g, labels: { ...g.labels, [stage]: label } };
      // A만 있을 때는 A를 초안 정답으로 둔다 (후보 고르기에 쓴다).
      if (stage === "a" && g.labeledBy === "draft") next.expected = res.expected;
      save(next);
      console.log(`  ${g.id} ${stage}: ${show(res.expected)}`);
      return;
    }
    const a = g.labels!.a!.expected, b = g.labels!.b!.expected;
    const diff = disagreements(a, b);
    if (!diff.length) {
      save({ ...g, expected: mergeAgreed(a, b), labels: { ...g.labels, agreed: true }, labeledBy: "consensus" });
      agreed++;
      return;
    }
    const user = `${input}\n\n## 라벨러 A\n${show(a)}\n이유: ${g.labels!.a!.notes || "-"}\n\n## 라벨러 B\n${show(b)}\n이유: ${g.labels!.b!.notes || "-"}\n\n갈린 기억: ${diff.join(", ")}\n\n최종 정답을 JSON으로 내라.`;
    const res = await ask(judgeSystem(labeling), user, g);
    if (!res) return void (failed++, console.log(`  ${g.id}: 판정 파싱 실패`));
    const errors = expectedErrors(g, res.expected);
    save({
      ...g,
      expected: res.expected,
      labels: { ...g.labels, agreed: false, adjudication: { labeler: "judge", model: args.model!, expected: res.expected, notes: res.notes } },
      labeledBy: "consensus",
      notes: errors.length ? `판정 형식 오류: ${errors.join("; ")}` : g.notes
    });
    judged++;
    console.log(`  ${g.id} 판정 (갈림 ${diff.join(",")}): ${show(res.expected)}`);
  } catch (error) {
    if (isFatalLlmError(error)) throw error;
    failed++;
    console.log(`  ${g.id}: 실패 ${String(error).slice(0, 200)}`);
  }
});
console.log(stage === "judge" ? `완료. 합의 ${agreed}, 판정 ${judged}, 실패 ${failed}` : `완료. 실패 ${failed}`);
