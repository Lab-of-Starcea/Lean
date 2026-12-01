// 끝에서 끝까지 채점. SPEC.md "채점" 3.
//
//   pnpm score:e2e <runId> [<runId> ...] [--cases dev|holdout|...] [--no-policy]
//
// 기본은 Extract 결정상 저장하지 않는 필수 사실(policy:e2e)을 점수에서 뺀다 (LABELING.md 결정 2). --no-policy면 라벨러 정답 그대로.
// 실행마다 data/runs/e2e/<runId>/score.md와 score.json을 쓰고, 여러 실행이면 비교표를 data/runs/e2e/compare-<분할>.md에 쓴다.
// 판정(judge:e2e)이 없는 기억은 "판정 없는 기억"으로 세고 점수에서 빠진다. 단계별 원인은 attribute:e2e 결과가 있을 때만.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { attributionOf, scoreCase, summarize, summaryTable, type CaseScore, type Summary } from "../../src/e2e/score.ts";
import type { E2ECaseOutput, StoreAudit } from "../../src/e2e/types.ts";
import { RUNS_DIR, loadCases, loadVerdicts, selectCases } from "./common.ts";

const { values: args, positionals } = parseArgs({ allowPositionals: true, options: { cases: { type: "string" }, "no-policy": { type: "boolean", default: false } } });
const usePolicy = !args["no-policy"];
if (!positionals.length) throw new Error("runId를 하나 이상 주세요");
const cases = selectCases(loadCases(), args.cases);
const readJson = <T>(f: string): T | undefined => (existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")) as T) : undefined);

const rows: Array<{ runId: string; confirmed: Summary; scores: CaseScore[] }> = [];
for (const runId of positionals) {
  const runDir = path.join(RUNS_DIR, runId);
  const meta = readJson<{ store: string; recall: string; model: string; promptVersion: string }>(path.join(runDir, "meta.json"))!;
  const scores = cases.map((c) => {
    const out = readJson<E2ECaseOutput>(path.join(runDir, "outputs", `${c.id}.json`));
    const audit = readJson<StoreAudit>(path.join(RUNS_DIR, "attribution", meta.store, `${c.id}.json`));
    return scoreCase(c, out, loadVerdicts(c.id), attributionOf(c, audit), audit, usePolicy);
  });
  const confirmedIds = new Set(cases.filter((c) => c.labeledBy !== "draft").map((c) => c.id));
  const confirmed = summarize(scores.filter((s) => confirmedIds.has(s.caseId)));
  const all = summarize(scores);
  const truncated = cases.filter((c) => c.history.truncatedBefore).length;
  const report = [
    `# 끝에서 끝까지 채점: ${runId}`,
    "",
    `- 저장소: ${meta.store}, 검색: ${meta.recall} (${meta.promptVersion}), 모델: ${meta.model}`,
    `- 케이스 ${cases.length}개${args.cases ? ` (${args.cases})` : ""}, 히스토리가 잘린 케이스 ${truncated}개`,
    `- Extract 결정 반영: ${usePolicy ? `켬 (policy 있는 케이스 ${cases.filter((c) => c.policy).length}개)` : "끔"}`,
    "",
    summaryTable("확정 점수 (consensus, model-review, human)", confirmed),
    summaryTable("참고 (draft 포함 전체)", all),
    "## 케이스별 (놓친 필수, 틀린 기억)",
    "",
    "| 케이스 | 놓친 필수 (단계) | 틀린 기억 | 무관 | 판정 없음 |",
    "|---|---|---|---|---|",
    ...scores
      .filter((s) => s.missed.length || s.wrong.length || s.irrelevant || s.unjudged || s.failed)
      .map((s) => `| ${s.caseId} | ${s.missed.map((id) => `${id}${s.stages?.[id] ? `(${s.stages[id]})` : ""}`).join(", ")} | ${s.wrong.map((w) => w.verdict).join(", ")} | ${s.irrelevant} | ${s.failed ? "실패" : s.unjudged || ""} |`),
    ""
  ].join("\n");
  writeFileSync(path.join(runDir, "score.md"), report);
  writeFileSync(path.join(runDir, "score.json"), JSON.stringify({ confirmed, all, scores }, null, 2));
  rows.push({ runId, confirmed, scores });
  console.log(`${runId}: 필수 도착 ${confirmed.hit}/${confirmed.required}, precision ${confirmed.useful}/${confirmed.recalled}, 틀린 기억 ${confirmed.wrong}, 누출 ${confirmed.leaks}, 판정 없음 ${confirmed.unjudged}`);
}

if (rows.length > 1) {
  const pct = (v: number | null) => (v === null ? "-" : `${(v * 100).toFixed(1)}%`);
  const table = [
    `# 끝에서 끝까지 비교 (${args.cases ?? "전체"}, 확정 점수)`,
    "",
    "| 실행 | 필수 도착률 | precision | F1 | 빈 시점 | 틀린 기억 (옛, 다름) | 누출 | 놓친 필수 원인 (추출, 갱신, 검색) | 남은 옛 사실 | 저장 안 하기로 한 사실 (저장소에 있음, 꺼냄) |",
    "|---|---|---|---|---|---|---|---|---|---|",
    ...rows.map(({ runId, confirmed: s }) => `| ${runId} | ${pct(s.recall)} (${s.hit}/${s.required}) | ${pct(s.precision)} | ${pct(s.f1)} | ${s.emptyCorrect}/${s.emptyCases} | ${s.wrong} (${s.stale}, ${s.false}) | ${s.leaks} | ${s.attributed ? `${s.stages.extract}, ${s.stages.update}, ${s.stages.recall}` : "-"} | ${s.attributed ? s.staleActive : "-"} | ${s.policyExcluded ? `${s.attributed ? s.policyStored : "-"}, ${s.policyRecalled} (필수 ${s.policyExcluded}개 뺌)` : "-"} |`),
    ""
  ].join("\n");
  const file = path.join(RUNS_DIR, `compare-${(args.cases ?? "all").replaceAll(",", "_").replace("+", "-")}${usePolicy ? "" : "-no-policy"}.md`);
  writeFileSync(file, table);
  console.log(`\n${table}\n위치: ${path.relative(process.cwd(), file)}`);
}
