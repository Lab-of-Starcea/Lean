// Lean Recall 채점 (규칙만). 정의는 SPEC.md "품질 기준".
import { MAX_RECALL } from "./types.ts";
import type { GoldenRecallCase, RecallExpected, RecallOutput } from "./types.ts";

export type CaseScore = {
  caseId: string;
  labeledBy: GoldenRecallCase["labeledBy"];
  parseFailed: boolean;
  formatErrors: string[];
  empty: boolean;
  requiredGroups: number;
  requiredHit: number;
  missed: string[][];
  selected: number;
  /** 고른 것 중 필수 또는 허용 */
  useful: number;
  noise: string[];
  leaks: string[];
  latencyMs?: number;
  tokens?: { input: number; output: number };
};

export function formatErrors(g: GoldenRecallCase, out: RecallOutput): string[] {
  const errors: string[] = [];
  const known = new Set([...g.input.memories.map((m) => m.id), ...g.hidden.map((m) => m.id)]);
  if (out.ids.length > MAX_RECALL) errors.push(`${out.ids.length}개 (최대 ${MAX_RECALL})`);
  const seen = new Set<string>();
  for (const id of out.ids) {
    if (!known.has(id)) errors.push(`없는 id ${id}`);
    if (seen.has(id)) errors.push(`중복 ${id}`);
    seen.add(id);
  }
  return errors;
}

export function expectedErrors(g: GoldenRecallCase, e: RecallExpected = g.expected): string[] {
  const errors: string[] = [];
  const visible = new Set(g.input.memories.map((m) => m.id));
  const all = [...e.required.flat(), ...e.allowed];
  for (const id of all) if (!visible.has(id)) errors.push(`보이지 않거나 없는 id ${id}`);
  if (new Set(all).size !== all.length) errors.push("같은 id가 두 번");
  if (e.required.some((grp) => grp.length === 0)) errors.push("빈 묶음");
  return errors;
}

export function scoreCase(g: GoldenRecallCase, out: RecallOutput | null, extra: { latencyMs?: number; tokens?: { input: number; output: number } } = {}): CaseScore {
  const base = { caseId: g.id, labeledBy: g.labeledBy, empty: g.expected.required.length === 0, requiredGroups: g.expected.required.length, ...extra };
  if (!out) return { ...base, parseFailed: true, formatErrors: [], requiredHit: 0, missed: g.expected.required, selected: 0, useful: 0, noise: [], leaks: [] };
  const hidden = new Set(g.hidden.map((m) => m.id));
  const visible = new Set(g.input.memories.map((m) => m.id));
  const ids = [...new Set(out.ids)].slice(0, MAX_RECALL);
  const picked = new Set(ids);
  const okIds = new Set([...g.expected.required.flat(), ...g.expected.allowed]);
  const missed = g.expected.required.filter((grp) => !grp.some((id) => picked.has(id)));
  return {
    ...base,
    parseFailed: false,
    formatErrors: formatErrors(g, out),
    requiredHit: g.expected.required.length - missed.length,
    missed,
    selected: ids.filter((id) => visible.has(id) || hidden.has(id)).length,
    useful: ids.filter((id) => okIds.has(id)).length,
    noise: ids.filter((id) => visible.has(id) && !okIds.has(id)),
    leaks: ids.filter((id) => hidden.has(id))
  };
}

const ratio = (a: number, b: number) => (b ? a / b : null);
const percentile = (xs: number[], p: number) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]!;
};

export type Summary = ReturnType<typeof summarize>;

export function summarize(scores: CaseScore[]) {
  const requiredGroups = scores.reduce((s, c) => s + c.requiredGroups, 0);
  const requiredHit = scores.reduce((s, c) => s + c.requiredHit, 0);
  const selected = scores.reduce((s, c) => s + c.selected, 0);
  const useful = scores.reduce((s, c) => s + c.useful, 0);
  const recall = ratio(requiredHit, requiredGroups);
  const precision = ratio(useful, selected);
  const emptyCases = scores.filter((c) => c.empty);
  const lat = scores.flatMap((c) => (c.latencyMs === undefined ? [] : [c.latencyMs]));
  return {
    cases: scores.length,
    requiredGroups,
    requiredHit,
    recall,
    selected,
    useful,
    precision,
    f1: recall !== null && precision !== null && recall + precision > 0 ? (2 * recall * precision) / (recall + precision) : null,
    emptyCases: emptyCases.length,
    emptyCorrect: emptyCases.filter((c) => !c.parseFailed && c.noise.length === 0 && c.leaks.length === 0).length,
    noise: scores.reduce((s, c) => s + c.noise.length, 0),
    leaks: scores.reduce((s, c) => s + c.leaks.length, 0),
    parseFailed: scores.filter((c) => c.parseFailed).length,
    formatErrorCases: scores.filter((c) => c.formatErrors.length).length,
    latencyP50: percentile(lat, 50),
    latencyP95: percentile(lat, 95),
    tokensIn: scores.reduce((s, c) => s + (c.tokens?.input ?? 0), 0),
    tokensOut: scores.reduce((s, c) => s + (c.tokens?.output ?? 0), 0)
  };
}

const pct = (v: number | null) => (v === null ? "-" : `${(v * 100).toFixed(1)}%`);

function table(title: string, s: Summary) {
  return [
    `### ${title} (케이스 ${s.cases}, 필수 묶음 ${s.requiredGroups})`,
    "",
    "| 항목 | 값 |",
    "|---|---|",
    `| 필수 recall | ${pct(s.recall)} (${s.requiredHit}/${s.requiredGroups}) |`,
    `| precision | ${pct(s.precision)} (${s.useful}/${s.selected}) |`,
    `| F1 | ${pct(s.f1)} |`,
    `| 빈 시점 정답 | ${s.emptyCorrect}/${s.emptyCases} |`,
    `| 잡음 (관련 없는 기억) | ${s.noise} |`,
    `| 사생활 누출 | ${s.leaks} |`,
    `| 파싱 실패, 형식 오류 케이스 | ${s.parseFailed}, ${s.formatErrorCases} |`,
    `| 지연 p50, p95 | ${s.latencyP50 ?? "-"}ms, ${s.latencyP95 ?? "-"}ms |`,
    `| 토큰 (입력, 출력) | ${s.tokensIn}, ${s.tokensOut} |`,
    ""
  ].join("\n");
}

export function renderReport(meta: { runId: string; system: string; model: string; promptVersion: string }, confirmed: Summary, all: Summary, scores: CaseScore[]) {
  return [
    `# Lean Recall 채점: ${meta.runId}`,
    "",
    `- 시스템: ${meta.system}, 모델: ${meta.model}, 프롬프트: ${meta.promptVersion}`,
    meta.system.startsWith("erica") ? "- Erica 기준선: 임베딩 대상이 제목 없이 내용만이고, Mercury Decide 재정렬은 재현하지 않는다 (SPEC.md)" : "",
    "",
    table("확정 점수 (consensus, model-review, human 케이스)", confirmed),
    table("참고 (draft 포함 전체)", all),
    "## 케이스별",
    "",
    "| 케이스 | 놓친 필수 | 잡음 | 누출 | 형식 |",
    "|---|---|---|---|---|",
    ...scores
      .filter((s) => s.missed.length || s.noise.length || s.leaks.length || s.formatErrors.length || s.parseFailed)
      .map((s) => `| ${s.caseId} | ${s.missed.map((g) => g.join("/")).join(", ")} | ${s.noise.join(", ")} | ${s.leaks.join(", ")} | ${s.parseFailed ? "파싱 실패" : s.formatErrors.join("; ")} |`),
    ""
  ].join("\n");
}
