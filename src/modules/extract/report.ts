// 채점 결과를 사람이 읽는 마크다운으로. 실제 대화가 들어가므로 data/runs/ 아래에만 쓴다.
import type { JudgeLogEntry } from "./evaluate.ts";
import type { RunMeta } from "./run.ts";
import type { CaseScore, Ratio, ScoreSummary } from "./score.ts";

const pct = (r: Ratio) => (r.value === null ? "–" : `${(r.value * 100).toFixed(1)}% (${r.num}/${r.den})`);

function summaryTable(title: string, s: ScoreSummary): string {
  const rows: Array<[string, string]> = [
    ["recall", pct(s.recall)],
    ["precision", pct(s.precision)],
    ["precision (엄격: acceptable 제외)", pct(s.strictPrecision)],
    ["F1", s.f1 === null ? "–" : `${(s.f1 * 100).toFixed(1)}%`],
    ["attribution", pct(s.attribution)],
    ["importance 범위 일치 (참고)", pct(s.importanceInRange)],
    ["mustNot 위반", `${s.mustNotViolations}건 · ${pct(s.mustNotHitRate)}`],
    ["빈 구간 정답 (참고)", pct(s.emptyCaseCorrect)],
    ["JSON 파싱 실패", pct(s.parseFailures)],
    ["형식 오류 기억", pct(s.formatIssueRate)],
    ["시점 위반 (3인칭)", pct(s.thirdPersonRate)]
  ];
  const unjudged = s.unjudgedCases.length ? `\n판정 없음(의미 지표에서 제외): ${s.unjudgedCases.join(", ")}\n` : "";
  return `### ${title} — ${s.cases}개 케이스 (판정 ${s.judgedCases})\n\n| 항목 | 값 |\n|---|---|\n${rows
    .map(([k, v]) => `| ${k} | ${v} |`)
    .join("\n")}\n${unjudged}`;
}

export function renderReport(args: {
  meta: RunMeta;
  unscoredFields?: readonly string[];
  judgeId: string | null;
  splits: { human: ScoreSummary; all: ScoreSummary };
  scores: CaseScore[];
  judgeLog: JudgeLogEntry[];
  missingOutputs: string[];
}): string {
  const { meta, splits, scores } = args;
  const lines: string[] = [];
  lines.push(`# 기억 추출 채점 — ${meta.runId}`);
  lines.push("");
  lines.push(`- system: ${meta.system} · model: ${meta.model} · prompt: ${meta.promptVersion} · 실행: ${meta.createdAt}`);
  lines.push(`- 판정기: ${args.judgeId ?? "없음 (규칙 항목만)"}`);
  if (args.unscoredFields?.length) {
    lines.push(`- **채점 제외 필드: ${args.unscoredFields.join(", ")}** (이 시스템이 내지 않아 기본값으로 채운 필드. 형식 오류에 넣지 않음)`);
  }
  if (args.missingOutputs.length) lines.push(`- 결과 파일 없음: ${args.missingOutputs.join(", ")}`);
  const failed = args.judgeLog.filter((l) => l.status === "failed");
  if (failed.length) lines.push(`- 판정 실패: ${failed.map((f) => `${f.caseId} (${f.error})`).join("; ")}`);
  lines.push("");
  lines.push("## 요약");
  lines.push("");
  if (splits.human.cases === 0) {
    lines.push("> 사람 검토가 끝난 케이스가 없다. 아래 점수는 **초안 라벨 기준 참고치**이며 확정 점수가 아니다.");
    lines.push("");
  } else {
    lines.push(summaryTable("확정 (labeledBy: human)", splits.human));
  }
  lines.push(summaryTable("전체 (draft 포함, 참고)", splits.all));
  lines.push("");
  lines.push("## 케이스별");
  for (const s of scores) {
    lines.push("");
    lines.push(
      `### ${s.caseId} (${s.labeledBy}) — 정답 ${s.matched}/${s.expectedCount}, 추출 ${s.extractedCount}` +
        (s.parseFailed ? " · **파싱 실패**" : "") +
        (s.mustNotHit.length ? ` · **mustNot ${s.mustNotHit.length}**` : "")
    );
    for (const [i, e] of s.detail.expected.entries()) {
      lines.push(`- ${e.matchedTo === null ? "✗ 놓침" : `✓ ← #${e.matchedTo}`} E${i} (${e.subjectUserKey ?? "channel"}) ${e.content}`);
    }
    for (const [i, x] of s.detail.extracted.entries()) {
      const flags = [
        x.verdict,
        x.subjectOk === false ? "subject 틀림" : "",
        x.importanceOk === false ? "importance 범위 밖" : "",
        x.mustNot.length ? `mustNot ${x.mustNot.join(",")}` : "",
        s.thirdPerson.includes(i) ? "3인칭" : ""
      ].filter(Boolean);
      lines.push(`- #${i} [${flags.join(" · ")}] (${x.subject ?? "channel"}, ${x.importance}) ${x.content}${x.reason ? ` — ${x.reason}` : ""}`);
    }
    const fmt = s.formatIssues.filter((f) => f.kind !== "parse");
    if (fmt.length) lines.push(`- 형식: ${fmt.map((f) => JSON.stringify(f)).join(" ")}`);
  }
  return lines.join("\n") + "\n";
}
