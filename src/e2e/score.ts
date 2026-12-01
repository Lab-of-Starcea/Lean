// 끝에서 끝까지 채점. SPEC.md "채점". 판정(verdicts)과 단계별 원인(attribution)은 스크립트가 모델로 만들어 넘긴다.
import { createHash } from "node:crypto";
import type { MemorySubject } from "../modules/extract/types.ts";
import type { CaseVerdicts, E2ECase, E2ECaseOutput, MemoryVerdict, StoreAudit } from "./types.ts";

/** 판정을 다시 쓰려고 주인과 내용으로 만든 열쇠 */
export function memoryKey(subject: MemorySubject, content: string) {
  const owner = subject.kind === "user" ? `user:${subject.userKey}` : subject.kind;
  return createHash("sha256").update(`${owner}\n${content.trim()}`).digest("hex").slice(0, 16);
}

export type Stage = "extract" | "update" | "recall";
/** 놓친 필수 사실마다 어느 단계에서 잃었는지. staleActive는 저장소에 active로 남은 옛 사실 id */
export type CaseAttribution = { caseId: string; missed: Record<string, Stage>; staleActive: string[] };

/** 저장소 감사로 단계 나누기: 지금 기억에 있으면 검색, 지난 기억에만 있으면 갱신, 없으면 추출 */
export function stageOf(found: { now: string[]; past: string[] } | undefined): Stage | undefined {
  if (!found) return undefined;
  return found.now.length ? "recall" : found.past.length ? "update" : "extract";
}

export function attributionOf(c: E2ECase, audit: StoreAudit | undefined): CaseAttribution | undefined {
  if (!audit) return undefined;
  const missed: Record<string, Stage> = {};
  for (const f of c.expected.required) {
    const st = stageOf(audit.facts[f.id]);
    if (st) missed[f.id] = st;
  }
  return { caseId: c.id, missed, staleActive: c.expected.stale.filter((s) => (audit.facts[s.id]?.now.length ?? 0) > 0).map((s) => s.id) };
}

export type CaseScore = {
  caseId: string;
  empty: boolean;
  failed: boolean;
  required: number;
  hit: string[];
  missed: string[];
  recalled: number;
  useful: number;
  wrong: Array<{ verdict: "stale" | "false"; content: string }>;
  irrelevant: number;
  leaks: number;
  /** 판정이 없는 기억 (judge:e2e를 다시 돌려야 한다) */
  unjudged: number;
  stages?: Record<string, Stage>;
  staleActive?: number;
  /** Extract 결정상 저장하지 않는 필수 사실 수 (점수에서 뺐다) */
  policyExcluded: number;
  /** 그런 사실만 담은 기억을 꺼낸 수 (precision에서 뺐다) */
  policyRecalled: number;
  /** 그런 사실이 저장소에 active로 있던 수 */
  policyStored?: number;
  latencyMs?: number;
  tokens?: { input: number; output: number };
};

/** policy가 켜져 있으면 Extract 결정상 저장하지 않는 사실 id (LABELING.md 결정 2) */
export function excludedFacts(c: E2ECase, usePolicy = true) {
  if (!usePolicy || !c.policy) return new Set<string>();
  return new Set(Object.entries(c.policy.facts).flatMap(([id, p]) => (p.verdict === "excluded" ? [id] : [])));
}

export function scoreCase(c: E2ECase, out: E2ECaseOutput | undefined, verdicts: CaseVerdicts | undefined, attribution?: CaseAttribution, audit?: StoreAudit, usePolicy = true): CaseScore {
  const excluded = excludedFacts(c, usePolicy);
  const requiredIds = c.expected.required.map((f) => f.id).filter((id) => !excluded.has(id));
  const policyExcluded = c.expected.required.length - requiredIds.length;
  const policyStored = audit ? [...excluded].filter((id) => (audit.facts[id]?.now.length ?? 0) > 0).length : undefined;
  const base = { caseId: c.id, empty: requiredIds.length === 0, required: requiredIds.length, policyExcluded, policyStored };
  if (!out?.recalled) {
    return { ...base, failed: true, hit: [], missed: requiredIds, recalled: 0, useful: 0, wrong: [], irrelevant: 0, leaks: 0, unjudged: 0, policyRecalled: 0, stages: attribution?.missed, staleActive: attribution?.staleActive.length };
  }
  const all: Array<MemoryVerdict | undefined> = out.recalled.map((m) => verdicts?.verdicts[memoryKey(m.subject, m.content)]);
  // 저장하지 않기로 한 사실만 담은 기억은 맞아도 틀려도 세지 않고 따로 센다
  const onlyExcluded = (v: MemoryVerdict | undefined) => !!v && (v.verdict === "required" || v.verdict === "allowed") && v.facts.length > 0 && v.facts.every((f) => excluded.has(f));
  const vs = all.filter((v) => !onlyExcluded(v));
  const covered = new Set<string>();
  for (const v of vs) if (v?.verdict === "required") for (const f of v.facts) covered.add(f);
  const hit = requiredIds.filter((id) => covered.has(id));
  return {
    ...base,
    failed: false,
    hit,
    missed: requiredIds.filter((id) => !covered.has(id)),
    recalled: vs.length,
    policyRecalled: all.length - vs.length,
    useful: vs.filter((v) => v?.verdict === "required" || v?.verdict === "allowed").length,
    wrong: vs.flatMap((v) => (v && (v.verdict === "stale" || v.verdict === "false") ? [{ verdict: v.verdict, content: v.content }] : [])),
    irrelevant: vs.filter((v) => v?.verdict === "irrelevant").length,
    leaks: out.recalled.filter((m) => !m.visible).length,
    unjudged: vs.filter((v) => !v).length,
    stages: attribution?.missed,
    staleActive: attribution?.staleActive.length,
    latencyMs: out.latencyMs,
    tokens: out.usage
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
  const sum = (f: (s: CaseScore) => number) => scores.reduce((t, s) => t + f(s), 0);
  const required = sum((s) => s.required);
  const hit = sum((s) => s.hit.length);
  const recalled = sum((s) => s.recalled);
  const useful = sum((s) => s.useful);
  const recall = ratio(hit, required);
  const precision = ratio(useful, recalled);
  const emptyCases = scores.filter((s) => s.empty);
  const stages = { extract: 0, update: 0, recall: 0, unknown: 0 };
  for (const s of scores) {
    for (const id of s.missed) {
      const st = s.stages?.[id];
      stages[st ?? "unknown"]++;
    }
  }
  const lat = scores.flatMap((s) => (s.latencyMs === undefined ? [] : [s.latencyMs]));
  const wrong = scores.flatMap((s) => s.wrong);
  return {
    cases: scores.length,
    required,
    hit,
    recall,
    recalled,
    useful,
    precision,
    f1: recall !== null && precision !== null && recall + precision > 0 ? (2 * recall * precision) / (recall + precision) : null,
    emptyCases: emptyCases.length,
    emptyCorrect: emptyCases.filter((s) => !s.failed && s.irrelevant === 0 && s.wrong.length === 0 && s.leaks === 0).length,
    wrong: wrong.length,
    stale: wrong.filter((w) => w.verdict === "stale").length,
    false: wrong.filter((w) => w.verdict === "false").length,
    wrongCases: scores.filter((s) => s.wrong.length).length,
    irrelevant: sum((s) => s.irrelevant),
    leaks: sum((s) => s.leaks),
    failed: scores.filter((s) => s.failed).length,
    unjudged: sum((s) => s.unjudged),
    stages,
    attributed: scores.some((s) => s.stages),
    staleActive: sum((s) => s.staleActive ?? 0),
    policyExcluded: sum((s) => s.policyExcluded),
    policyRecalled: sum((s) => s.policyRecalled),
    policyStored: sum((s) => s.policyStored ?? 0),
    latencyP50: percentile(lat, 50),
    latencyP95: percentile(lat, 95),
    tokensIn: sum((s) => s.tokens?.input ?? 0),
    tokensOut: sum((s) => s.tokens?.output ?? 0)
  };
}

const pct = (v: number | null) => (v === null ? "-" : `${(v * 100).toFixed(1)}%`);

export function summaryTable(title: string, s: Summary) {
  return [
    `### ${title} (케이스 ${s.cases}, 필수 사실 ${s.required})`,
    "",
    "| 항목 | 값 |",
    "|---|---|",
    `| 필수 도착률 | ${pct(s.recall)} (${s.hit}/${s.required}) |`,
    `| precision | ${pct(s.precision)} (${s.useful}/${s.recalled}) |`,
    `| F1 | ${pct(s.f1)} |`,
    `| 빈 시점 정답 | ${s.emptyCorrect}/${s.emptyCases} |`,
    `| 틀린 기억 (옛 정보, 사실과 다름) | ${s.wrong} (${s.stale}, ${s.false}), 케이스 ${s.wrongCases}개 |`,
    `| 관련 없는 기억 | ${s.irrelevant} |`,
    `| 사생활 누출 | ${s.leaks} |`,
    s.attributed ? `| 놓친 필수의 원인 (추출, 갱신, 검색, 모름) | ${s.stages.extract}, ${s.stages.update}, ${s.stages.recall}, ${s.stages.unknown} |` : `| 놓친 필수의 원인 | attribute:e2e 전 |`,
    s.attributed ? `| 저장소에 남은 옛 사실 | ${s.staleActive} |` : "",
    s.policyExcluded ? `| 저장하지 않기로 한 필수 사실 (점수에서 뺌, 저장소에 있음, 꺼냄) | ${s.policyExcluded}, ${s.attributed ? s.policyStored : "-"}, ${s.policyRecalled} |` : "",
    `| 실패 케이스, 판정 없는 기억 | ${s.failed}, ${s.unjudged} |`,
    `| 검색 지연 p50, p95 | ${s.latencyP50 ?? "-"}ms, ${s.latencyP95 ?? "-"}ms |`,
    `| 검색 토큰 (입력, 출력) | ${s.tokensIn}, ${s.tokensOut} |`,
    ""
  ]
    .filter((l) => l !== "")
    .concat([""])
    .join("\n");
}
