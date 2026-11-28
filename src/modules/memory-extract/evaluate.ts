// 골든셋 + 실행 결과 → 판정(캐시) → 점수. CLI(scripts/memory-extract/score.ts)와 테스트가 같이 쓴다.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { checkFormat } from "./run.ts";
import type { RunCaseOutput, UnscoredField } from "./run.ts";
import { judgeCacheKey, sanitizeJudgeResult } from "./judge.ts";
import type { Judge, JudgeRequest, JudgeResult } from "./judge.ts";
import { scoreCase } from "./score.ts";
import type { CaseScore } from "./score.ts";
import type { GoldenCase } from "./types.ts";

export type JudgeLogEntry = {
  caseId: string;
  status: "cached" | "judged" | "skipped-empty" | "skipped-no-judge" | "skipped-parse" | "failed";
  warnings?: string[];
  error?: string;
};

export type EvaluateOptions = {
  judge: Judge | null;
  /** 판정 캐시 폴더. 같은 입력이면 다시 호출하지 않는다. */
  cacheDir?: string;
  concurrency?: number;
  /** 채점에서 뺄 필드 (RunMeta.unscoredFields) */
  unscoredFields?: readonly UnscoredField[];
};

export async function evaluate(
  goldens: GoldenCase[],
  outputs: Map<string, RunCaseOutput>,
  opts: EvaluateOptions
): Promise<{ scores: CaseScore[]; judgeLog: JudgeLogEntry[]; missingOutputs: string[] }> {
  const judgeLog: JudgeLogEntry[] = [];
  const judged = new Map<string, JudgeResult>();
  if (opts.cacheDir) mkdirSync(opts.cacheDir, { recursive: true });

  const tasks = goldens.map((g) => async () => {
    const run = outputs.get(g.id);
    if (!run || checkFormat(run, g.input.messages, opts.unscoredFields).some((f) => f.kind === "parse")) {
      judgeLog.push({ caseId: g.id, status: "skipped-parse" });
      return;
    }
    const memories = run.output!.memories;
    if (memories.length === 0) {
      judgeLog.push({ caseId: g.id, status: "skipped-empty" });
      return;
    }
    if (!opts.judge) {
      judgeLog.push({ caseId: g.id, status: "skipped-no-judge" });
      return;
    }
    const req: JudgeRequest = { golden: g, memories };
    const key = judgeCacheKey(opts.judge.id, req);
    const cacheFile = opts.cacheDir ? path.join(opts.cacheDir, `${key}.json`) : null;
    if (cacheFile && existsSync(cacheFile)) {
      const cached = JSON.parse(readFileSync(cacheFile, "utf8")) as { result: JudgeResult; warnings: string[] };
      judged.set(g.id, cached.result);
      judgeLog.push({ caseId: g.id, status: "cached", warnings: cached.warnings });
      return;
    }
    try {
      const raw = await opts.judge.judge(req);
      const { result, warnings } = sanitizeJudgeResult(raw, {
        expected: g.expected.length,
        mustNot: g.mustNot.length,
        extracted: memories.length
      });
      judged.set(g.id, result);
      if (cacheFile) {
        writeFileSync(cacheFile, JSON.stringify({ caseId: g.id, judgeId: opts.judge.id, raw, result, warnings }, null, 2) + "\n");
      }
      judgeLog.push({ caseId: g.id, status: "judged", warnings });
    } catch (err) {
      judgeLog.push({ caseId: g.id, status: "failed", error: String(err) });
    }
  });
  await runPool(tasks, opts.concurrency ?? 4);

  judgeLog.sort((a, b) => a.caseId.localeCompare(b.caseId));
  const scores = goldens.map((g) => scoreCase(g, outputs.get(g.id), judged.get(g.id) ?? null, opts.unscoredFields));
  const missingOutputs = goldens.filter((g) => !outputs.has(g.id)).map((g) => g.id);
  return { scores, judgeLog, missingOutputs };
}

async function runPool(tasks: Array<() => Promise<void>>, n: number) {
  let i = 0;
  const worker = async () => {
    while (i < tasks.length) await tasks[i++]!();
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(n, tasks.length)) }, worker));
}
