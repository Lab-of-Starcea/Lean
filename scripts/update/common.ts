// Lean Update 스크립트 공용: 경로, Anthropic 호출, 골든셋 읽기.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { complete } from "../core/llm.ts";
import type { GoldenUpdateCase } from "../../src/modules/update/types.ts";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const GOLDEN_DIR = path.resolve(process.env.GOLDEN_DIR ?? path.join(ROOT, "data/golden/update"));
// 분할 파일은 골든셋 폴더 옆에 "<폴더>-split.json"으로 둔다 (update → update-split.json).
export const SPLIT_FILE = path.resolve(process.env.SPLIT_FILE ?? `${GOLDEN_DIR}-split.json`);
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

/** 모델 호출. 경로(API / claude -p)는 LLM_BACKEND로 고른다 (scripts/core/llm.ts). */
export async function callClaude(opts: { model: string; system: string; user: string; maxTokens: number; thinking?: boolean }): Promise<CallResult> {
  const r = await complete(opts);
  return { text: r.text, stopReason: r.stopReason, usage: { input: r.usage.input + r.usage.cacheRead + r.usage.cacheCreation, output: r.usage.output } };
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
