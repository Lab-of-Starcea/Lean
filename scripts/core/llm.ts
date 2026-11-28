// 모델 호출 한 곳. 두 가지 경로를 고를 수 있다 (2026-11-29 사용자 결정).
//
//   LLM_BACKEND=api         (기본) Anthropic API를 직접 부른다. .env의 ANTHROPIC_API_KEY 요금이 나간다.
//                            최종 holdout 비교처럼 조건을 고정해야 하는 측정은 이 경로로 한다.
//   LLM_BACKEND=claude-cli  Mac에 로그인된 Claude Code를 `claude -p`로 부른다. Max 플랜 사용량으로 돈다.
//                            자동 개선 루프처럼 여러 번 반복하는 실행에 쓴다.
//
// claude-cli 경로의 차이 (meta.json의 backend로 구분된다):
// - thinking을 끄는 설정을 줄 수 없다. max_tokens도 CLI가 정한다. 그래서 점수가 API 경로와 조금 다를 수 있다.
// - 프로젝트 CLAUDE.md를 읽지 않게 빈 임시 폴더에서 실행하고, 도구와 MCP를 끈다.
// - 사용 한도에 걸리면 기다렸다가 다시 시도한다 (CLAUDE_CLI_WAIT_SEC, 기본 300초부터 두 배씩, 최대 30분, CLAUDE_CLI_MAX_RETRIES회).
// - ANTHROPIC_API_KEY는 claude 프로세스에 넘기지 않는다. 넘기면 Max 플랜 대신 API 요금이 나간다.
// 준비: 터미널에서 Claude Code CLI를 설치하고 `claude`를 한 번 실행해 Max 계정으로 로그인한다.
//       데스크톱 앱 안에 든 claude 바이너리는 따로 로그인돼 있지 않아서 쓸 수 없다(2026-11-29 확인).
// 환경 변수: CLAUDE_BIN(기본 "claude"), CLAUDE_CLI_ARGS(추가 인자, 공백 구분)
import Anthropic from "@anthropic-ai/sdk";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

export type LlmBackend = "api" | "claude-cli";

export function llmBackend(): LlmBackend {
  const v = (process.env.LLM_BACKEND ?? "api").trim();
  if (v !== "api" && v !== "claude-cli") throw new Error(`LLM_BACKEND는 api 또는 claude-cli: ${v}`);
  return v;
}

export type CompleteOptions = {
  model: string;
  system: string;
  user: string;
  maxTokens: number;
  /** true면 모델 기본(adaptive) thinking. false면 sonnet-5-5에서 thinking을 끈다(API 경로만). */
  thinking?: boolean;
  /** API 경로에서만 쓰는 추가 설정 (예: output_config) */
  apiExtra?: Record<string, unknown>;
};

export type CompleteResult = {
  text: string;
  stopReason: string | null;
  usage: { input: number; output: number; cacheRead: number; cacheCreation: number };
  backend: LlmBackend;
};

/** 사용 한도, 과부하처럼 기다리면 풀리는 실패 */
export class RetryableLlmError extends Error {}

let client: Anthropic | null = null;

async function viaApi(o: CompleteOptions): Promise<CompleteResult> {
  client ??= new Anthropic({ maxRetries: 4 });
  const thinkingOff = !o.thinking && o.model.startsWith("claude-sonnet-5-5");
  const params = {
    model: o.model,
    max_tokens: o.maxTokens,
    system: [{ type: "text" as const, text: o.system, cache_control: { type: "ephemeral" as const } }],
    messages: [{ role: "user" as const, content: o.user }],
    ...(thinkingOff ? { thinking: { type: "between_tools" as const } } : {}),
    ...(o.apiExtra ?? {})
  };
  // 긴 응답(판정기 32k 토큰 등)은 스트리밍이 필요하다.
  const res = o.maxTokens > 8000 ? await client.messages.stream(params).finalMessage() : await client.messages.create(params);
  return {
    text: res.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join(""),
    stopReason: res.stop_reason,
    usage: {
      input: res.usage.input_tokens,
      output: res.usage.output_tokens,
      cacheRead: res.usage.cache_read_input_tokens ?? 0,
      cacheCreation: res.usage.cache_creation_input_tokens ?? 0
    },
    backend: "api"
  };
}

type CliResult = {
  type?: string;
  subtype?: string;
  is_error?: boolean;
  result?: string;
  stop_reason?: string | null;
  usage?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };
};

const RETRYABLE = /usage limit|rate.?limit|limit reached|overloaded|too many requests|\b429\b|\b529\b|try again/i;

function runCli(o: CompleteOptions): Promise<CompleteResult> {
  const bin = process.env.CLAUDE_BIN ?? "claude";
  const extra = (process.env.CLAUDE_CLI_ARGS ?? "").split(/\s+/).filter(Boolean);
  const args = [
    "-p",
    "--model", o.model,
    "--system-prompt", o.system,
    "--output-format", "json",
    "--max-turns", "1",
    "--tools", "",
    "--strict-mcp-config",
    ...extra
  ];
  const cwd = mkdtempSync(path.join(tmpdir(), "lean-llm-"));
  return new Promise((resolve, reject) => {
    // .env의 API 키가 자식 프로세스로 넘어가면 claude가 Max 로그인 대신 API 키로 청구한다. 빼고 넘긴다.
    const env = { ...process.env };
    delete env.ANTHROPIC_API_KEY;
    delete env.ANTHROPIC_AUTH_TOKEN;
    const child = spawn(bin, args, { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
    let out = "", err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", (e) => reject(e));
    child.on("close", (code) => {
      rmSync(cwd, { recursive: true, force: true });
      let parsed: CliResult | undefined;
      try {
        parsed = JSON.parse(out.trim().split("\n").at(-1) ?? "") as CliResult;
      } catch {
        parsed = undefined;
      }
      const message = parsed?.result ?? (err.trim() || out.trim() || `exit ${code}`);
      if (!parsed || parsed.is_error || code !== 0) {
        const msg = `claude-cli 실패 (exit ${code}, ${parsed?.subtype ?? "no-json"}): ${message.slice(0, 300)}`;
        return reject(RETRYABLE.test(message) ? new RetryableLlmError(msg) : new Error(msg));
      }
      const u = parsed.usage ?? {};
      resolve({
        text: parsed.result ?? "",
        stopReason: parsed.stop_reason ?? parsed.subtype ?? null,
        usage: { input: u.input_tokens ?? 0, output: u.output_tokens ?? 0, cacheRead: u.cache_read_input_tokens ?? 0, cacheCreation: u.cache_creation_input_tokens ?? 0 },
        backend: "claude-cli"
      });
    });
    child.stdin.end(o.user);
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function viaCli(o: CompleteOptions): Promise<CompleteResult> {
  let wait = Number(process.env.CLAUDE_CLI_WAIT_SEC ?? 300) * 1000;
  const maxRetries = Number(process.env.CLAUDE_CLI_MAX_RETRIES ?? 12);
  for (let attempt = 0; ; attempt++) {
    try {
      return await runCli(o);
    } catch (error) {
      if (!(error instanceof RetryableLlmError) || attempt >= maxRetries) throw error;
      console.log(`  사용 한도 또는 과부하. ${Math.round(wait / 1000)}초 기다렸다가 다시 시도 (${attempt + 1}/${maxRetries}): ${error.message.slice(0, 120)}`);
      await sleep(wait);
      wait = Math.min(wait * 2, 30 * 60 * 1000);
    }
  }
}

export function complete(o: CompleteOptions): Promise<CompleteResult> {
  return llmBackend() === "claude-cli" ? viaCli(o) : viaApi(o);
}

/** 이 오류가 나면 실행 전체를 멈춘다 (키 오류, API 사용 한도). 케이스 하나의 실패로 기록하지 않는다. */
export function isFatalLlmError(error: unknown) {
  return error instanceof Anthropic.RateLimitError || error instanceof Anthropic.AuthenticationError || error instanceof RetryableLlmError;
}

export function describeLlmError(error: unknown) {
  return error instanceof Anthropic.APIError ? `api_${error.status}: ${error.message}` : String(error);
}

/** meta.json에 남길 호출 조건 */
export function backendMeta(model: string) {
  const backend = llmBackend();
  return backend === "api"
    ? { backend, thinking: model.startsWith("claude-sonnet-5-5") ? "between_tools (끔)" : "model default" }
    : { backend, thinking: "CLI 기본값 (끌 수 없음)", note: "Max 플랜 claude -p, 빈 임시 폴더, 도구·MCP 끔" };
}
