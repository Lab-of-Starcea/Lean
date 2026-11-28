// 채점 결과 → 마크다운 보고서
import type { CaseScore, Summary } from "./score.ts";
import { UPDATE_ACTIONS } from "./types.ts";

const pct = (v: number | null) => (v === null ? "-" : `${(v * 100).toFixed(1)}%`);

function summaryTable(title: string, s: Summary) {
  return [
    `### ${title} (케이스 ${s.cases}, 새 기억 ${s.incoming})`,
    "",
    "| 항목 | 값 |",
    "|---|---|",
    `| 정확도 | ${pct(s.accuracy)} (${s.correct}/${s.incoming}) |`,
    `| 기억 훼손 | ${s.damaging} |`,
    `| 중복 방치 | ${s.duplicateLeft} |`,
    `| 잊기 실패 | ${s.forgetMissed} |`,
    `| 파싱 실패 케이스 | ${s.parseFailed} |`,
    `| 형식 오류 케이스 | ${s.formatErrorCases} |`,
    "",
    "| action | 정답 수 | 예측 수 | precision | recall |",
    "|---|---|---|---|---|",
    ...UPDATE_ACTIONS.map((a) => {
      const x = s.byAction[a];
      return `| ${a} | ${x.expected} | ${x.predicted} | ${pct(x.precision)} | ${pct(x.recall)} |`;
    }),
    "",
    "정답(행) 대비 예측(열):",
    "",
    `| 정답 \\ 예측 | ${[...UPDATE_ACTIONS, "none"].join(" | ")} |`,
    `|---|${[...UPDATE_ACTIONS, "none"].map(() => "---").join("|")}|`,
    ...UPDATE_ACTIONS.map((a) => `| ${a} | ${[...UPDATE_ACTIONS, "none"].map((b) => s.confusion[a]?.[b] ?? 0).join(" | ")} |`),
    ""
  ].join("\n");
}

export function renderReport(meta: { runId: string; system: string; model: string; promptVersion: string }, human: Summary, all: Summary, scores: CaseScore[]) {
  const wrong = scores.flatMap((s) =>
    s.outcomes
      .filter((o) => !o.correct)
      .map((o) => `| ${s.caseId} | ${o.incoming} | ${o.expected.action} ${o.expected.targets.join(",")} | ${o.predicted ? `${o.predicted.action} ${o.predicted.targets.join(",")}` : "없음"} | ${o.damaging ? "훼손" : o.duplicateLeft ? "중복" : o.forgetMissed ? "잊기 실패" : ""} |`)
  );
  return [
    `# Lean Update 채점: ${meta.runId}`,
    "",
    `- 시스템: ${meta.system}, 모델: ${meta.model}, 프롬프트: ${meta.promptVersion}`,
    meta.system === "erica-fingerprint" ? "- Erica 기준선은 임베딩 0.94 사람 검토 단계를 재현하지 않는다 (SPEC.md)" : "",
    "",
    summaryTable("확정 점수 (사람 검토 케이스)", human),
    summaryTable("참고 (초안 포함 전체)", all),
    "## 틀린 결정",
    "",
    "| 케이스 | 새 기억 | 정답 | 예측 | 유형 |",
    "|---|---|---|---|---|",
    ...wrong,
    "",
    ...scores.filter((s) => s.formatErrors.length).map((s) => `- ${s.caseId} 형식 오류: ${s.formatErrors.join("; ")}`)
  ].join("\n");
}
