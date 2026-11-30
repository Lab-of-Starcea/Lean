// Lean Recall 실행 결과 채점 (규칙만).
//   pnpm score:recall <runId> [--cases dev|holdout|rc-001,...]
// 출력: data/runs/recall/<runId>/score.json, score.md
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { renderReport, scoreCase, summarize } from "../../src/modules/recall/score.ts";
import type { RecallOutput } from "../../src/modules/recall/types.ts";
import { RUNS_DIR, loadCases, selectCases } from "./common.ts";

const { values: args, positionals } = parseArgs({ allowPositionals: true, options: { cases: { type: "string" } } });
const runId = positionals[0];
if (!runId) throw new Error("사용: pnpm score:recall <runId> [--cases dev]");
const runDir = path.join(RUNS_DIR, runId);
const meta = JSON.parse(readFileSync(path.join(runDir, "meta.json"), "utf8"));
const scores = selectCases(loadCases(), args.cases).map((g) => {
  const file = path.join(runDir, "outputs", `${g.id}.json`);
  const rec = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as { output: RecallOutput | null; latencyMs?: number; usage?: { input: number; output: number } }) : null;
  return scoreCase(g, rec?.output ?? null, { latencyMs: rec?.latencyMs, tokens: rec?.usage });
});
const confirmed = summarize(scores.filter((s) => s.labeledBy !== "draft"));
const all = summarize(scores);
writeFileSync(path.join(runDir, "score.json"), JSON.stringify({ meta, cases: args.cases ?? "all", confirmed, all, scores }, null, 2));
writeFileSync(path.join(runDir, "score.md"), renderReport(meta, confirmed, all, scores));
const pct = (v: number | null) => (v === null ? "-" : `${(v * 100).toFixed(1)}%`);
console.log(`${runId}: 확정 ${confirmed.cases}개 recall ${pct(confirmed.recall)} precision ${pct(confirmed.precision)} F1 ${pct(confirmed.f1)} 빈 시점 ${confirmed.emptyCorrect}/${confirmed.emptyCases} 누출 ${confirmed.leaks}`);
console.log(`보고서: ${path.join(runDir, "score.md")}`);
