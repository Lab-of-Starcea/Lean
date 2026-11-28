// Lean Update 스크립트 공용: 경로, Anthropic 호출, 골든셋 읽기.
import Anthropic from "@anthropic-ai/sdk";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { GoldenUpdateCase } from "../../src/modules/update/types.ts";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const GOLDEN_DIR = path.resolve(process.env.GOLDEN_DIR ?? path.join(ROOT, "data/golden/update"));
export const SPLIT_FILE = path.join(ROOT, "data/golden/update-split.json");
export const RUNS_DIR = path.join(ROOT, "data/runs/update");
export const EXTRACT_ALL_DIR = path.join(RUNS_DIR, "extract-all");

export function loadGoldenUpdateDir(dir = GOLDEN_DIR): GoldenUpdateCase[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => JSON.parse(readFileSync(path.join(dir, f), "utf8")) as GoldenUpdateCase);
}

export type Split = { dev: string[]; holdout: string[] };
export function loadSplit(): Split {
  return JSON.parse(readFileSync(SPLIT_FILE, "utf8")) as Split;
}

/** --cases 값: "dev", "holdout", 또는 쉼표로 이은 id */
export function selectCases(cases: GoldenUpdateCase[], spec?: string) {
  if (!spec) return cases;
  const wanted = new Set(spec === "dev" || spec === "holdout" ? loadSplit()[spec] : spec.split(","));
  return cases.filter((c) => wanted.has(c.id));
}

export type CallResult = { text: string; stopReason: string | null; usage: { input: number; output: number } };

/** Lean Extract 실행과 같은 호출 조건: sonnet이면 thinking 끔, 시스템 프롬프트 캐시. */
export async function callClaude(
  client: Anthropic,
  opts: { model: string; system: string; user: string; maxTokens: number; thinking?: boolean }
): Promise<CallResult> {
  const thinkingOff = !opts.thinking && opts.model.startsWith("claude-sonnet-5-5");
  const res = await client.messages.create({
    model: opts.model,
    max_tokens: opts.maxTokens,
    system: [{ type: "text", text: opts.system, cache_control: { type: "ephemeral" } }],
    messages: [{ role: "user", content: opts.user }],
    ...(thinkingOff ? { thinking: { type: "between_tools" as const } } : {})
  });
  return {
    text: res.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join(""),
    stopReason: res.stop_reason,
    usage: {
      input: res.usage.input_tokens + (res.usage.cache_read_input_tokens ?? 0) + (res.usage.cache_creation_input_tokens ?? 0),
      output: res.usage.output_tokens
    }
  };
}

/** 작업 목록을 동시에 n개씩 처리한다. */
export async function pool<T>(items: T[], n: number, fn: (item: T) => Promise<void>) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.max(1, n) }, async () => {
      while (next < items.length) await fn(items[next++]!);
    })
  );
}
