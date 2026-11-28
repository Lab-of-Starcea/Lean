// Lean Update 실행: Erica 기준선(LLM 없음) 또는 Lean 프롬프트를 골든셋에 돌린다. 채점은 score:update.
//
//   pnpm run:update --system erica|lean-v1 [--model claude-sonnet-5-5] [--cases dev|holdout|up-001,...] [--run-id ID] [--concurrency 4]
//
// 출력: data/runs/update/<runId>/ (git 제외). 이미 있는 케이스 파일은 건너뛴다.
import Anthropic from "@anthropic-ai/sdk";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { ericaUpdate } from "../../src/modules/update/erica-baseline.ts";
import { buildLeanUpdatePrompt, parseLeanUpdateOutput } from "../../src/modules/update/lean.ts";
import type { UpdateOutput } from "../../src/modules/update/types.ts";
import { ROOT, RUNS_DIR, callClaude, loadGoldenUpdateDir, pool, selectCases } from "./common.ts";

const { values: args } = parseArgs({
  options: {
    system: { type: "string", default: "lean-v1" },
    model: { type: "string", default: "claude-sonnet-5-5" },
    cases: { type: "string" },
    "run-id": { type: "string" },
    concurrency: { type: "string", default: "4" }
  }
});
const system = args.system!;
const isErica = system === "erica";
const model = isErica ? "none" : args.model!;
let template = "";
let promptVersion = "erica-fingerprint";
if (!isErica) {
  const file = path.join(ROOT, "src/modules/update/prompts", `${system}.md`);
  template = readFileSync(file, "utf8");
  promptVersion = `${system}@${createHash("sha256").update(template).digest("hex").slice(0, 8)}`;
}

const cases = selectCases(loadGoldenUpdateDir(), args.cases);
const runId = args["run-id"] ?? `${isErica ? "erica-fingerprint" : `${system}__${model}`}__${args.cases && ["dev", "holdout"].includes(args.cases) ? args.cases : new Date().toISOString().slice(0, 10)}`;
const runDir = path.join(RUNS_DIR, runId);
mkdirSync(path.join(runDir, "outputs"), { recursive: true });
writeFileSync(
  path.join(runDir, "meta.json"),
  JSON.stringify({ runId, system: isErica ? "erica-fingerprint" : system, model, promptVersion, createdAt: new Date().toISOString() }, null, 2)
);

type CaseOutput = { caseId: string; raw: string; output: UpdateOutput | null; error?: string; usage?: { input: number; output: number } };
const todo = cases.filter((c) => !existsSync(path.join(runDir, "outputs", `${c.id}.json`)));
console.log(`${runId}: ${cases.length}개 중 ${todo.length}개 실행`);
const client = isErica ? null : new Anthropic({ maxRetries: 4 });
let failed = 0;

await pool(todo, Number(args.concurrency), async (g) => {
  let out: CaseOutput;
  if (isErica) {
    const output = ericaUpdate(g.input);
    out = { caseId: g.id, raw: "", output };
  } else {
    const { system: sys, user } = buildLeanUpdatePrompt(g.input, template);
    try {
      const r = await callClaude(client!, { model, system: sys, user, maxTokens: 4000 });
      const parsed = parseLeanUpdateOutput(r.text);
      const error = parsed.output ? undefined : r.stopReason === "max_tokens" ? "json_truncated" : parsed.error;
      out = { caseId: g.id, raw: r.text, output: parsed.output, usage: r.usage, ...(error ? { error } : {}) };
    } catch (error) {
      if (error instanceof Anthropic.RateLimitError || error instanceof Anthropic.AuthenticationError) throw error;
      out = { caseId: g.id, raw: "", output: null, error: String(error) };
    }
  }
  if (!out.output) failed++;
  writeFileSync(path.join(runDir, "outputs", `${g.id}.json`), JSON.stringify(out, null, 2));
});
console.log(`완료. 실패 ${failed}개. 채점: pnpm score:update ${runId}${args.cases ? ` --cases ${args.cases}` : ""}`);
