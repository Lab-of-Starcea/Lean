// Lean Recall 실행: Erica 기준선(임베딩) 또는 Lean 프롬프트를 골든셋에 돌린다. 채점은 score:recall.
//
//   pnpm run:recall --system erica|lean-v1 [--model claude-sonnet-5-5] [--cases dev|holdout|rc-001,...] [--run-id ID] [--concurrency auto]
//
// Erica는 OpenRouter 임베딩(OPENROUTER_API_KEY)을 쓰고 data/runs/recall/embeddings.json에 캐시한다.
// 출력: data/runs/recall/<runId>/ (git 제외). 이미 있는 케이스 파일은 건너뛴다.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { ericaQuery, ericaRecall } from "../../src/modules/recall/erica-baseline.ts";
import { buildLeanRecallPrompt, parseLeanRecallOutput } from "../../src/modules/recall/lean.ts";
import type { RecallOutput } from "../../src/modules/recall/types.ts";
import { EMBED_DIMENSIONS, EMBED_MODEL, EmbeddingCache } from "../core/embed.ts";
import { backendMeta, isFatalLlmError, concurrencyOf } from "../core/llm.ts";
import { EMBED_CACHE, RECALL_SET, ROOT, RUNS_DIR, callClaude, loadCases, pool, selectCases, isSplitSpec } from "./common.ts";
import { cosine } from "../../src/modules/recall/erica-baseline.ts";
import type { RecallInput } from "../../src/modules/recall/types.ts";

const { values: args } = parseArgs({
  options: {
    system: { type: "string", default: "lean-v1" },
    model: { type: "string", default: "claude-sonnet-5-5" },
    cases: { type: "string" },
    "run-id": { type: "string" },
    prefilter: { type: "string" },
    concurrency: { type: "string", default: "auto" }
  }
});
const system = args.system!;
const isErica = system === "erica";
const model = isErica ? EMBED_MODEL : args.model!;
let template = "";
let promptVersion = "erica-embedding";
if (!isErica) {
  template = readFileSync(path.join(ROOT, "src/modules/recall/prompts", `${system}.md`), "utf8");
  promptVersion = `${system}@${createHash("sha256").update(template).digest("hex").slice(0, 8)}`;
}
const cases = selectCases(loadCases(), args.cases);
const prefilter = !isErica && args.prefilter ? Number(args.prefilter) : 0;
const tag = `${RECALL_SET === "stress" ? "stress-" : ""}${args.cases && isSplitSpec(args.cases) ? args.cases.replaceAll("+", "-") : new Date().toISOString().slice(0, 10)}`;
const runId = args["run-id"] ?? `${isErica ? "erica-embedding" : `${system}${prefilter ? `+emb${prefilter}` : ""}__${model}`}__${tag}`;
/** 미리 거르기용 검색어: 최근 메시지 3개 */
const contextQuery = (input: RecallInput) => input.messages.slice(-3).map((m) => m.content).join("\n");
const runDir = path.join(RUNS_DIR, runId);
mkdirSync(path.join(runDir, "outputs"), { recursive: true });
writeFileSync(
  path.join(runDir, "meta.json"),
  JSON.stringify({ runId, system: isErica ? "erica-embedding" : `${system}${prefilter ? `+emb${prefilter}` : ""}`, set: RECALL_SET, model, promptVersion, createdAt: new Date().toISOString(), params: isErica ? { dimensions: EMBED_DIMENSIONS, via: "openrouter" } : backendMeta(model) }, null, 2)
);

type CaseOutput = { caseId: string; raw: string; output: RecallOutput | null; error?: string; latencyMs?: number; usage?: { input: number; output: number }; trace?: unknown };
const todo = cases.filter((c) => !existsSync(path.join(runDir, "outputs", `${c.id}.json`)));
console.log(`${runId}: ${cases.length}개 중 ${todo.length}개 실행`);

let cache: EmbeddingCache | null = null;
if ((isErica || prefilter) && todo.length) {
  cache = new EmbeddingCache(EMBED_CACHE);
  const n = await cache.ensure(todo.flatMap((g) => [isErica ? ericaQuery(g.input) : contextQuery(g.input), ...g.input.memories.map((m) => m.content)]));
  cache.save();
  console.log(`임베딩 새로 ${n}개`);
}

let failed = 0;
await pool(todo, isErica ? 1 : concurrencyOf(args.concurrency), async (g) => {
  let out: CaseOutput;
  if (isErica) {
    const byId = new Map(g.input.memories.map((m) => [m.id, m.content]));
    const embed = (key: string) => cache!.get(key === "query" ? ericaQuery(g.input) : byId.get(key)!.slice(0, 8000))!;
    const { output, trace } = ericaRecall(g.input, embed);
    out = { caseId: g.id, raw: "", output, trace: trace.slice(0, 15) };
  } else {
    let input = g.input;
    if (prefilter && input.memories.length > prefilter) {
      const q = cache!.get(contextQuery(input).slice(0, 8000))!;
      const keep = new Set(
        input.memories
          .map((m) => ({ id: m.id, s: cosine(q, cache!.get(m.content.slice(0, 8000))!) }))
          .sort((a, b) => b.s - a.s)
          .slice(0, prefilter)
          .map((x) => x.id)
      );
      input = { ...input, memories: input.memories.filter((m) => keep.has(m.id)) };
    }
    const { system: sys, user } = buildLeanRecallPrompt(input, template);
    const started = Date.now();
    try {
      const r = await callClaude({ model, system: sys, user, maxTokens: 2000 });
      const parsed = parseLeanRecallOutput(r.text);
      const error = parsed.output ? undefined : parsed.error;
      out = { caseId: g.id, raw: r.text, output: parsed.output, latencyMs: Date.now() - started, usage: r.usage, ...(error ? { error } : {}) };
    } catch (error) {
      if (isFatalLlmError(error)) throw error;
      out = { caseId: g.id, raw: "", output: null, error: String(error) };
    }
  }
  if (!out.output) failed++;
  writeFileSync(path.join(runDir, "outputs", `${g.id}.json`), JSON.stringify(out, null, 2));
});
console.log(`완료. 실패 ${failed}개. 채점: pnpm score:recall ${runId}${args.cases ? ` --cases ${args.cases}` : ""}`);
