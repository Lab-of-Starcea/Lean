// Lean Recall 스크립트 공용: 경로, 골든셋 읽기, 분할.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { GoldenRecallCase } from "../../src/modules/recall/types.ts";
import type { WindowRecord } from "../../src/modules/recall/store.ts";

export { callClaude, pool } from "../update/common.ts";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
/** RECALL_SET=stress면 큰 저장소 시험(data/golden/recall-stress, 같은 id와 분할)을 쓴다. SPEC.md "큰 저장소 시험" */
export const RECALL_SET = (process.env.RECALL_SET ?? "main") === "stress" ? "stress" : "main";
export const GOLDEN_DIR = path.resolve(process.env.GOLDEN_DIR ?? path.join(ROOT, RECALL_SET === "stress" ? "data/golden/recall-stress" : "data/golden/recall"));
export const MAIN_GOLDEN_DIR = path.join(ROOT, "data/golden/recall");
export const POOL_DIR = path.resolve(process.env.RECALL_POOL_DIR ?? path.join(ROOT, "data/golden/recall-pool"));
export const SPLIT_FILE = path.join(ROOT, "data/golden/recall-split.json");
export const REVIEW_FILE = path.join(ROOT, RECALL_SET === "stress" ? "data/golden/recall-stress-review.json" : "data/golden/recall-review.json");
/** 분할별 검토 대상 파일. holdout은 예전 이름 그대로, 다른 분할은 recall-review-<분할>.json */
export const reviewFileFor = (split: string) => (split === "holdout" ? REVIEW_FILE : REVIEW_FILE.replace(/\.json$/, `-${split}.json`));
export const RUNS_DIR = path.join(ROOT, "data/runs/recall");
export const STORE_DIR = path.join(RUNS_DIR, "store");
export const EMBED_CACHE = path.join(RUNS_DIR, "embeddings.json");
export const EXTRACT_ALL_DIR = path.join(ROOT, "data/runs/update/extract-all");

export function loadCases(dir = GOLDEN_DIR): GoldenRecallCase[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => JSON.parse(readFileSync(path.join(dir, f), "utf8")) as GoldenRecallCase);
}

/** holdout2: 2026-11-30 v5 루프용 새 holdout. 이때부터 기존 holdout은 개선용(dev와 합침)이다 (AUTO-LOOP.md) */
export type Split = { dev: string[]; holdout: string[]; holdout2?: string[] };
export const SPLIT_NAMES = ["dev", "holdout", "holdout2"] as const;
/** "dev", "holdout", "holdout2" 또는 "dev+holdout"처럼 +로 이은 분할 이름인가 */
export const isSplitSpec = (spec: string) => spec.split("+").every((s) => (SPLIT_NAMES as readonly string[]).includes(s));
export const loadSplit = (): Split => JSON.parse(readFileSync(SPLIT_FILE, "utf8")) as Split;

/** --cases 값: "dev", "holdout", "holdout2", "dev+holdout"처럼 +로 이은 분할, 또는 쉼표로 이은 id */
export function selectCases(cases: GoldenRecallCase[], spec?: string) {
  if (!spec) return cases;
  const split = loadSplit();
  const wanted = new Set(isSplitSpec(spec) ? spec.split("+").flatMap((s) => split[s as keyof Split] ?? []) : spec.split(","));
  return cases.filter((c) => wanted.has(c.id));
}

/** extract-all 결과 전체 (대화방, 구간 번호 순) */
export function loadWindows(extractRun: string): WindowRecord[] {
  const dir = path.join(EXTRACT_ALL_DIR, extractRun);
  const out: WindowRecord[] = [];
  for (const chatId of readdirSync(dir).sort()) {
    for (const f of readdirSync(path.join(dir, chatId)).filter((f) => f.endsWith(".json")).sort()) {
      const r = JSON.parse(readFileSync(path.join(dir, chatId, f), "utf8")) as WindowRecord;
      out.push({ chatId, index: r.index, messages: r.messages, output: r.output });
    }
  }
  return out;
}

/** 대화에 나온 사람 이름 (고정 가명) */
export function collectNames(windows: WindowRecord[]) {
  const names = new Map<string, string>();
  for (const w of windows) for (const m of w.messages) if (m.role === "user" && m.userKey && !names.has(m.userKey)) names.set(m.userKey, m.author);
  return [...names].map(([userKey, name]) => ({ userKey, name }));
}
