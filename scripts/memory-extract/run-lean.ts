// Lean 기억 추출 프롬프트를 골든셋 구간에 돌려 실행 결과를 만든다. 채점은 score:memory-extract가 한다.
//
//   pnpm extract:memory-extract [--prompt lean-v1] [--model claude-sonnet-5-5] [--limit N] [--cases me-001,me-002] [--run-id ID] [--concurrency 4]
//
// 출력: data/runs/memory-extract/<runId>/ (git 제외). 이미 있는 케이스 파일은 건너뛴다(이어 돌리기).
// 골든셋 위치는 GOLDEN_DIR 환경 변수로 바꿀 수 있다(기본 data/golden/memory-extract).
//
// Erica 기준선(run-erica-baseline.ts)과 공정하게 비교하려고 호출 조건을 똑같이 맞춘다:
// 같은 모델, thinking 끔(between_tools), max_tokens 4000, temperature 생략, 시스템 프롬프트 캐시.
import Anthropic from "@anthropic-ai/sdk";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { loadGoldenDir } from "../../src/modules/memory-extract/golden.ts";
import { buildLeanV1Prompt, LEAN_V1_PROMPT_VERSION, parseLeanV1Output, type ParseNote } from "../../src/modules/memory-extract/lean-v1.ts";
import type { ExtractOutput, GoldenCase } from "../../src/modules/memory-extract/types.ts";

// 실행 결과 형식 (SPEC.md "실행 결과 형식")
//   <runId>/meta.json              { runId, system, model, promptVersion, createdAt, ... }
//   <runId>/outputs/<caseId>.json  { caseId, raw, output | null, error? }
//   <runId>/debug/<caseId>.json    파싱 메모, 토큰 사용량. 채점에 쓰지 않는다.
type CaseOutput = { caseId: string; raw: string; output: ExtractOutput | null; error?: string };
type CaseDebug = { caseId: string; stopReason: string | null; latencyMs: number; usage?: Record<string, number>; parseNotes?: ParseNote[] };

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const GOLDEN_DIR = path.resolve(process.env.GOLDEN_DIR ?? path.join(ROOT, "data/golden/memory-extract"));

const { values: args } = parseArgs({
  options: {
    prompt: { type: "string", default: LEAN_V1_PROMPT_VERSION }, // prompts/<이름>.md. 입력 형식·파싱은 v1과 같다
    model: { type: "string", default: "claude-sonnet-5-5" },
    limit: { type: "string" },
    cases: { type: "string" },
    "run-id": { type: "string" },
    concurrency: { type: "string", default: "4" }
  }
});
const PROMPT_FILE = path.join(ROOT, "src/modules/memory-extract/prompts", `${args.prompt}.md`);
const PROMPT_VERSION = args.prompt!;
const PROMPT_TEMPLATE = readFileSync(PROMPT_FILE, "utf8");

const MAX_TOKENS = 4000; // Erica 기준선과 같다
const model = args.model!;
const thinkingOff = model.startsWith("claude-sonnet-5-5");
const promptHash = createHash("sha256").update(readFileSync(PROMPT_FILE)).digest("hex").slice(0, 8);

async function runCase(client: Anthropic, g: GoldenCase): Promise<{ out: CaseOutput; debug: CaseDebug }> {
  const { system, user, refs } = buildLeanV1Prompt(g.input, PROMPT_TEMPLATE);
  const started = Date.now();
  try {
    const res = await client.messages.create({
      model,
      max_tokens: MAX_TOKENS,
      system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
      messages: [{ role: "user", content: user }],
      ...(thinkingOff ? { thinking: { type: "between_tools" as const } } : {})
    });
    const text = res.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
    const parsed = parseLeanV1Output(text, refs);
    const error = parsed.output
      ? undefined
      : res.stop_reason === "max_tokens" ? "json_truncated"
      : res.stop_reason === "refusal" ? "refusal"
      : parsed.error;
    return {
      out: { caseId: g.id, raw: text, output: parsed.output, ...(error ? { error } : {}) },
      debug: {
        caseId: g.id,
        stopReason: res.stop_reason,
        latencyMs: Date.now() - started,
        usage: {
          inputTokens: res.usage.input_tokens,
          outputTokens: res.usage.output_tokens,
          cacheReadInputTokens: res.usage.cache_read_input_tokens ?? 0,
          cacheCreationInputTokens: res.usage.cache_creation_input_tokens ?? 0
        },
        parseNotes: parsed.notes
      }
    };
  } catch (error) {
    if (error instanceof Anthropic.RateLimitError || error instanceof Anthropic.AuthenticationError) throw error;
    const message = error instanceof Anthropic.APIError ? `api_${error.status}: ${error.message}` : String(error);
    return {
      out: { caseId: g.id, raw: "", output: null, error: message },
      debug: { caseId: g.id, stopReason: null, latencyMs: Date.now() - started }
    };
  }
}

async function main() {
  let cases = loadGoldenDir(GOLDEN_DIR).map((x) => x.golden);
  if (args.cases) {
    const wanted = new Set(args.cases.split(","));
    cases = cases.filter((c) => wanted.has(c.id));
  }
  if (args.limit) cases = cases.slice(0, Number(args.limit));

  const runId = args["run-id"] ?? `${PROMPT_VERSION}__${model}__${new Date().toISOString().slice(0, 10)}`;
  const runDir = path.join(ROOT, "data/runs/memory-extract", runId);
  const outputsDir = path.join(runDir, "outputs");
  const debugDir = path.join(runDir, "debug");
  mkdirSync(outputsDir, { recursive: true });
  mkdirSync(debugDir, { recursive: true });
  const meta = {
    runId,
    system: PROMPT_VERSION,
    model,
    promptVersion: `${PROMPT_VERSION}@${promptHash}`,
    createdAt: new Date().toISOString(),
    params: {
      max_tokens: MAX_TOKENS,
      thinking: thinkingOff ? { type: "between_tools" } : "model default (adaptive)",
      temperature: "omitted"
    },
    notes: [
      `프롬프트: src/modules/memory-extract/prompts/${PROMPT_VERSION}.md (promptVersion의 해시는 이 파일의 sha256 앞 8자리)`,
      "메시지는 m번호, 사용자는 u번호로 보여 주고 응답의 번호를 실제 id·userKey로 되돌렸다",
      "후처리 없음: 개수 상한·안전 필터·내용 수정 없이 모델 출력을 그대로 채점한다"
    ]
  };
  writeFileSync(path.join(runDir, "meta.json"), JSON.stringify(meta, null, 2));

  const todo = cases.filter((c) => !existsSync(path.join(outputsDir, `${c.id}.json`)));
  console.log(`${runId}: ${cases.length}개 중 ${todo.length}개 실행 (나머지는 이미 있음)`);
  const client = new Anthropic({ maxRetries: 4 });

  let next = 0;
  let totalIn = 0, totalOut = 0, failed = 0;
  async function worker() {
    while (next < todo.length) {
      const g = todo[next++]!;
      const { out, debug } = await runCase(client, g);
      writeFileSync(path.join(outputsDir, `${g.id}.json`), JSON.stringify(out, null, 2));
      writeFileSync(path.join(debugDir, `${g.id}.json`), JSON.stringify(debug, null, 2));
      const u = debug.usage ?? {};
      totalIn += (u.inputTokens ?? 0) + (u.cacheReadInputTokens ?? 0) + (u.cacheCreationInputTokens ?? 0);
      totalOut += u.outputTokens ?? 0;
      if (!out.output) failed++;
      console.log(`  ${g.id}: ${out.output ? `기억 ${out.output.memories.length}개` : `실패 (${out.error})`} [${debug.stopReason}]`);
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Number(args.concurrency)) }, worker));
  console.log(`완료. 실패 ${failed}개, 입력 토큰 ${totalIn}, 출력 토큰 ${totalOut}`);
  console.log(`결과: ${path.relative(ROOT, runDir)}`);
  console.log(`채점: pnpm score:memory-extract ${runId}`);
}

await main();
