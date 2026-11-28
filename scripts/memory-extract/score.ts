// 실행 결과(run) 하나를 골든셋으로 채점한다.
// 사용: pnpm score:memory-extract <runId> [--no-judge] [--judge-model claude-opus-5-5] [--effort high] [--concurrency 4]
//        [--unscored evidence,category]  (meta.json의 unscoredFields와 합친다)
//        [--cases me-001,me-002]  (이 케이스만 채점. 자동 개선 루프의 dev/holdout 분할용)
//   결과: data/runs/memory-extract/<runId>/score.json, score.md
//   판정 캐시: data/runs/memory-extract/.judge-cache/ (골든셋 라벨이나 출력이 바뀐 케이스만 다시 판정)
import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { loadGoldenDir, validateGoldenCase } from "../../src/modules/memory-extract/golden.ts";
import { loadRun, UNSCORED_FIELDS } from "../../src/modules/memory-extract/run.ts";
import type { UnscoredField } from "../../src/modules/memory-extract/run.ts";
import { evaluate } from "../../src/modules/memory-extract/evaluate.ts";
import { summarizeSplits } from "../../src/modules/memory-extract/score.ts";
import { renderReport } from "../../src/modules/memory-extract/report.ts";
import { JUDGE_VERSION } from "../../src/modules/memory-extract/judge.ts";
import { createAnthropicJudge, DEFAULT_JUDGE_MODEL } from "./anthropic-judge.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    "no-judge": { type: "boolean", default: false },
    "judge-model": { type: "string", default: DEFAULT_JUDGE_MODEL },
    effort: { type: "string", default: "high" },
    unscored: { type: "string", default: "" },
    concurrency: { type: "string", default: "4" },
    cases: { type: "string", default: "" },
    golden: { type: "string", default: path.join(root, "data/golden/memory-extract") },
    runs: { type: "string", default: path.join(root, "data/runs/memory-extract") }
  }
});

const runId = positionals[0];
if (!runId) {
  console.error("사용: pnpm score:memory-extract <runId> [--no-judge]");
  process.exit(2);
}

try {
  process.loadEnvFile(path.join(root, ".env"));
} catch {
  // .env가 없으면 환경 변수를 그대로 쓴다
}

const wantedCases = new Set(values.cases!.split(",").map((s) => s.trim()).filter(Boolean));
const goldens = loadGoldenDir(values.golden!).map(({ file, golden }) => {
  const errors = validateGoldenCase(golden);
  if (errors.length) throw new Error(`골든셋 형식 오류 ${file}: ${errors.join("; ")} — pnpm validate:memory-extract 먼저`);
  return golden;
}).filter((g) => wantedCases.size === 0 || wantedCases.has(g.id));
if (wantedCases.size > 0 && goldens.length !== wantedCases.size) {
  throw new Error(`--cases 중 골든셋에 없는 케이스가 있음 (${wantedCases.size}개 중 ${goldens.length}개만 찾음)`);
}
const runDir = path.join(values.runs!, runId);
const { meta, outputs } = loadRun(runDir);

const extraUnscored = values.unscored!.split(",").map((s) => s.trim()).filter(Boolean);
for (const f of extraUnscored) {
  if (!(UNSCORED_FIELDS as readonly string[]).includes(f)) throw new Error(`--unscored는 ${UNSCORED_FIELDS.join(", ")} 중에서: ${f}`);
}
const unscoredFields = [...new Set([...(meta.unscoredFields ?? []), ...(extraUnscored as UnscoredField[])])];

const effort = values.effort as "low" | "medium" | "high";
const judge = values["no-judge"] ? null : createAnthropicJudge({ model: values["judge-model"], effort });
const { scores, judgeLog, missingOutputs } = await evaluate(goldens, outputs, {
  judge,
  cacheDir: path.join(values.runs!, ".judge-cache"),
  concurrency: Number(values.concurrency),
  unscoredFields
});
const splits = summarizeSplits(scores);

writeFileSync(
  path.join(runDir, "score.json"),
  JSON.stringify(
    {
      runId,
      meta,
      judge: judge?.id ?? null,
      judgeVersion: JUDGE_VERSION,
      unscoredFields,
      scoredAt: new Date().toISOString(),
      goldenReviewed: `${splits.human.cases}/${splits.all.cases}`,
      summary: splits,
      judgeLog,
      cases: scores
    },
    null,
    2
  ) + "\n"
);
writeFileSync(
  path.join(runDir, "score.md"),
  renderReport({ meta, unscoredFields, judgeId: judge?.id ?? null, splits, scores, judgeLog, missingOutputs })
);

const fmt = (v: number | null) => (v === null ? "–" : `${(v * 100).toFixed(1)}%`);
for (const [name, s] of Object.entries(splits)) {
  if (s.cases === 0) continue;
  console.log(
    `[${name}] ${s.cases}개 (판정 ${s.judgedCases}) | recall ${fmt(s.recall.value)} | precision ${fmt(s.precision.value)} | ` +
      `attribution ${fmt(s.attribution.value)} | mustNot ${s.mustNotViolations}건 | 파싱 실패 ${s.parseFailures.num} | ` +
      `형식 오류 ${fmt(s.formatIssueRate.value)} | 3인칭 ${fmt(s.thirdPersonRate.value)}`
  );
}
if (unscoredFields.length) console.log(`채점 제외 필드: ${unscoredFields.join(", ")}`);
if (splits.human.cases === 0) console.log("※ 검토 완료(human) 케이스가 0개라 확정 점수는 없다. 위 값은 초안 기준 참고치.");
const counts = judgeLog.reduce<Record<string, number>>((a, l) => ((a[l.status] = (a[l.status] ?? 0) + 1), a), {});
console.log(`판정: ${JSON.stringify(counts)} → ${path.relative(root, path.join(runDir, "score.md"))}`);
if (judgeLog.some((l) => l.status === "failed")) process.exitCode = 1;
