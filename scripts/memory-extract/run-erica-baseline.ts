// Erica 기억 추출 프롬프트를 골든셋 구간에 다시 돌려 기준선 출력을 만든다.
//
//   pnpm baseline:memory-extract [--model claude-sonnet-5-5] [--limit N] [--cases me-001,me-002] [--run-id ID] [--concurrency 4]
//
// 출력: data/runs/memory-extract/<runId>/ (git 제외). 이미 있는 케이스 파일은 건너뛴다(이어 돌리기).
// Erica 후처리용 안전 장치(개인정보 가림, 안전 분류기)는 Erica 저장소(ERICA_DIR, 기본 ~/Desktop/Erica)에서
// 수정 없이 불러온다.
import Anthropic from "@anthropic-ai/sdk";
import { register } from "node:module";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { loadGoldenDir } from "../../src/modules/memory-extract/golden.ts";
import { buildEricaPrompt, parseEricaOutput, type EricaFilters } from "../../src/modules/memory-extract/erica-baseline.ts";
import type { ExtractOutput, GoldenCase } from "../../src/modules/memory-extract/types.ts";

// 실행 결과 형식은 채점기(score:memory-extract)와 맞춘다.
//   <runId>/meta.json              { runId, system, model, promptVersion, createdAt, ... }
//   <runId>/outputs/<caseId>.json  { caseId, raw, output | null, error? }
//   <runId>/debug/<caseId>.json    Erica 중간 산출물(summary, newFacts, 버려진 후보), 토큰 사용량. 채점에 쓰지 않는다.
type CaseOutput = { caseId: string; raw: string; output: ExtractOutput | null; error?: string };
type CaseDebug = { caseId: string; stopReason: string | null; latencyMs: number; usage?: Record<string, number>; extra?: Record<string, unknown> };

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const GOLDEN_DIR = path.join(ROOT, "data/golden/memory-extract");

const { values: args } = parseArgs({
  options: {
    model: { type: "string", default: "claude-sonnet-5-5" },
    limit: { type: "string" },
    cases: { type: "string" },
    "run-id": { type: "string" },
    concurrency: { type: "string", default: "4" }
  }
});

// Erica는 압축 호출에 thinking을 켜지 않았고 max_tokens를 min(max(설정값, 2400), 4000)으로 잡았다.
// 당시 서리 설정(16384) 기준 4000. temperature 0.2는 현재 API가 받지 않아 뺀다.
const MAX_TOKENS = 4000;
const model = args.model!;
const thinkingOff = model.startsWith("claude-sonnet-5-5");
const params = {
  max_tokens: MAX_TOKENS,
  thinking: thinkingOff ? { type: "between_tools" } : "model default (adaptive)",
  temperature: "omitted (Erica: 0.2, 현재 API에서 거부됨)"
};

async function loadEricaFilters(): Promise<EricaFilters> {
  const ericaDir = path.resolve(process.env.ERICA_DIR ?? path.join(os.homedir(), "Desktop/Erica"));
  register(pathToFileURL(path.join(ROOT, "scripts/memory-extract/erica-alias-hook.mjs")));
  const pii = await import(pathToFileURL(path.join(ericaDir, "src/lib/mercury/pii.ts")).href);
  const classifier = await import(pathToFileURL(path.join(ericaDir, "src/lib/mercury/classifier.ts")).href);
  return {
    redactMemoryPii: pii.redactMemoryPii,
    // Erica one.ts inspectMemory와 같은 판정
    isMemorySafe: (text) => classifier.classifySafety({ phase: "memory_pre", text }).memoryAction === "allow_store"
  };
}

async function runCase(client: Anthropic, g: GoldenCase, filters: EricaFilters): Promise<{ out: CaseOutput; debug: CaseDebug }> {
  const { system, user } = buildEricaPrompt(g.input);
  const started = Date.now();
  try {
    const request: Anthropic.MessageCreateParamsNonStreaming = {
      model,
      max_tokens: MAX_TOKENS,
      system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
      messages: [{ role: "user", content: user }],
      ...(thinkingOff ? { thinking: { type: "between_tools" } } : {})
    };
    const res = await client.messages.create(request);
    const text = res.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
    const parsed = parseEricaOutput(text, g.input, filters);
    const error = parsed.output ? undefined : res.stop_reason === "max_tokens" ? "json_truncated" : "json_parse_failed";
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
        extra: {
          parsedOk: parsed.parsedOk,
          summary: parsed.summary,
          newFacts: parsed.newFacts,
          rawCandidates: parsed.rawCandidates,
          dropped: parsed.dropped
        }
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

  const runId = args["run-id"] ?? `erica-compact__${model}__${new Date().toISOString().slice(0, 10)}`;
  const runDir = path.join(ROOT, "data/runs/memory-extract", runId);
  const outputsDir = path.join(runDir, "outputs");
  const debugDir = path.join(runDir, "debug");
  mkdirSync(outputsDir, { recursive: true });
  mkdirSync(debugDir, { recursive: true });
  const meta = {
    runId,
    system: "erica-compact",
    model,
    promptVersion: "erica-compact.ts@createCompactDraft",
    createdAt: new Date().toISOString(),
    params,
    // Erica는 category·evidence를 내지 않는다. 채점기는 이 필드를 점수에서 뺀다.
    unscoredFields: ["evidence", "category"],
    notes: [
      "프롬프트: Erica compact.ts createCompactDraft 원문, extractCandidates=true, 기존 핵심 사실·직전 요약 없음",
      "후처리: Erica normalizeCandidate·5개 상한·inspectMemory·resolveMemoryCandidateOwner·다인원 무주 후보 제외를 그대로 적용",
      "subject: Erica가 고른 subjectUserKey(구간 안 userKey일 때만) → 1인 구간이면 그 사람 → 아니면 channel",
      "Erica는 category·evidence를 내지 않는다. category는 'event'로, evidence는 []로 채웠다. 둘 다 채점에 쓰지 말 것"
    ]
  };
  writeFileSync(path.join(runDir, "meta.json"), JSON.stringify(meta, null, 2));

  const todo = cases.filter((c) => !existsSync(path.join(outputsDir, `${c.id}.json`)));
  console.log(`${runId}: ${cases.length}개 중 ${todo.length}개 실행 (나머지는 이미 있음)`);
  const filters = await loadEricaFilters();
  const client = new Anthropic({ maxRetries: 4 });

  let next = 0;
  let totalIn = 0, totalOut = 0, failed = 0;
  async function worker() {
    while (next < todo.length) {
      const g = todo[next++]!;
      const { out, debug } = await runCase(client, g, filters);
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
}

await main();
