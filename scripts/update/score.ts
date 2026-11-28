// Lean Update 실행 결과 채점 (규칙만).
//   pnpm score:update <runId> [--cases dev|holdout|up-001,...]
// 출력: data/runs/update/<runId>/score.json, score.md
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { renderReport } from "../../src/modules/update/report.ts";
import { scoreCase, summarize } from "../../src/modules/update/score.ts";
import type { UpdateOutput } from "../../src/modules/update/types.ts";
import { RUNS_DIR, loadGoldenUpdateDir, selectCases } from "./common.ts";

const { values: args, positionals } = parseArgs({ allowPositionals: true, options: { cases: { type: "string" } } });
const runId = positionals[0];
if (!runId) throw new Error("사용: pnpm score:update <runId> [--cases dev]");
const runDir = path.join(RUNS_DIR, runId);
const meta = JSON.parse(readFileSync(path.join(runDir, "meta.json"), "utf8"));

const cases = selectCases(loadGoldenUpdateDir(), args.cases).filter((g) => g.expected.length > 0);
const scores = cases.map((g) => {
  const file = path.join(runDir, "outputs", `${g.id}.json`);
  const output = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as { output: UpdateOutput | null }).output : null;
  return scoreCase(g, output);
});
const human = summarize(scores.filter((s) => s.labeledBy === "human"));
const all = summarize(scores);
writeFileSync(path.join(runDir, "score.json"), JSON.stringify({ meta, cases: args.cases ?? "all", human, all, scores }, null, 2));
writeFileSync(path.join(runDir, "score.md"), renderReport(meta, human, all, scores));
const pct = (v: number | null) => (v === null ? "-" : `${(v * 100).toFixed(1)}%`);
console.log(`${runId}: 사람 검토 ${human.cases}개 정확도 ${pct(human.accuracy)} 훼손 ${human.damaging} 중복 ${human.duplicateLeft} | 전체 ${all.cases}개 정확도 ${pct(all.accuracy)} 훼손 ${all.damaging} 중복 ${all.duplicateLeft} 잊기 실패 ${all.forgetMissed}`);
console.log(`보고서: ${path.join(runDir, "score.md")}`);
