// Lean Update 채점 (규칙만). 정의는 SPEC.md "품질 기준".
import { UPDATE_ACTIONS } from "./types.ts";
import type { ExpectedDecision, GoldenUpdateCase, UpdateAction, UpdateDecision, UpdateOutput } from "./types.ts";

export type DecisionOutcome = {
  incoming: string;
  expected: ExpectedDecision;
  predicted: UpdateDecision | null;
  correct: boolean;
  /** 멀쩡한 기억을 바꾸거나 지움 */
  damaging: boolean;
  /** reinforce·revise가 정답인데 add */
  duplicateLeft: boolean;
  /** forget이 정답인데 다른 것 */
  forgetMissed: boolean;
};

export type CaseScore = {
  caseId: string;
  labeledBy: "human" | "draft";
  parseFailed: boolean;
  formatErrors: string[];
  outcomes: DecisionOutcome[];
};

const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));
const needsTargets = (a: UpdateAction) => a === "reinforce" || a === "revise";

function matches(p: UpdateDecision, action: UpdateAction, targets: string[]) {
  if (p.action !== action) return false;
  if (action === "add" || action === "skip") return true;
  return sameSet(p.targets, targets);
}

/**
 * alsoAccept의 revise·forget은 인정하지 않는다 (LABELING.md "세부 기준", 2026-11-29).
 * 합친 문장 없이 revise를 인정하면 기존 기억을 덮어써 정보를 잃는 결정도 정답이 된다.
 */
export const ACCEPTABLE_ALTERNATIVES: readonly UpdateAction[] = ["add", "reinforce", "skip"];

export function isCorrect(p: UpdateDecision, e: ExpectedDecision) {
  return matches(p, e.action, e.targets) ||
    (e.alsoAccept ?? []).some((a) => ACCEPTABLE_ALTERNATIVES.includes(a.action) && matches(p, a.action, a.targets));
}

export function formatErrors(g: GoldenUpdateCase, out: UpdateOutput): string[] {
  const errors: string[] = [];
  const incomingIds = new Set(g.input.incoming.map((m) => m.id));
  const existingIds = new Set(g.input.existing.map((m) => m.id));
  const seen = new Set<string>();
  for (const d of out.decisions) {
    if (!incomingIds.has(d.incoming)) errors.push(`없는 incoming: ${d.incoming}`);
    if (seen.has(d.incoming)) errors.push(`incoming 중복: ${d.incoming}`);
    seen.add(d.incoming);
    if (!(UPDATE_ACTIONS as readonly string[]).includes(d.action)) errors.push(`${d.incoming}: 잘못된 action ${String(d.action)}`);
    for (const t of d.targets) if (!existingIds.has(t)) errors.push(`${d.incoming}: 없는 대상 ${t}`);
    if (needsTargets(d.action) && d.targets.length === 0) errors.push(`${d.incoming}: ${d.action}에 대상 없음`);
    if (d.action === "reinforce" && d.targets.length > 1) errors.push(`${d.incoming}: reinforce 대상이 여러 개`);
    if (d.action === "revise" && !d.content?.trim()) errors.push(`${d.incoming}: revise에 content 없음`);
  }
  for (const id of incomingIds) if (!seen.has(id)) errors.push(`결정 누락: ${id}`);
  return errors;
}

export function scoreCase(g: GoldenUpdateCase, out: UpdateOutput | null): CaseScore {
  const outcomes: DecisionOutcome[] = [];
  const byIncoming = new Map<string, UpdateDecision>();
  for (const d of out?.decisions ?? []) if (!byIncoming.has(d.incoming)) byIncoming.set(d.incoming, d);

  for (const e of g.expected) {
    const p = byIncoming.get(e.incoming) ?? null;
    const correct = p !== null && isCorrect(p, e);
    const destructive = p !== null && (p.action === "revise" || p.action === "forget");
    const damaging = !correct && destructive && (
      !["revise", "forget"].includes(e.action) ||
      // 대상이 틀렸다: 정답에 없는 기억을 바꾸거나 지웠다.
      // alsoAccept(강화·추가·버림)의 대상은 바꾸거나 지워도 되는 기억이 아니므로 면제하지 않는다 (2026-11-29).
      p.targets.some((t) => !e.targets.includes(t))
    );
    outcomes.push({
      incoming: e.incoming,
      expected: e,
      predicted: p,
      correct,
      damaging,
      duplicateLeft: !correct && (e.action === "reinforce" || e.action === "revise") && p?.action === "add",
      forgetMissed: e.action === "forget" && p?.action !== "forget"
    });
  }
  return {
    caseId: g.id,
    labeledBy: g.labeledBy,
    parseFailed: out === null,
    formatErrors: out ? formatErrors(g, out) : [],
    outcomes
  };
}

export type ActionStat = { expected: number; predicted: number; correct: number; precision: number | null; recall: number | null };

export type Summary = {
  cases: number;
  incoming: number;
  correct: number;
  accuracy: number | null;
  damaging: number;
  duplicateLeft: number;
  forgetMissed: number;
  parseFailed: number;
  formatErrorCases: number;
  byAction: Record<UpdateAction, ActionStat>;
  /** 정답 action → 예측 action (예측 없음은 "none") */
  confusion: Record<string, Record<string, number>>;
};

const ratio = (a: number, b: number) => (b === 0 ? null : a / b);

export function summarize(scores: CaseScore[]): Summary {
  const outcomes = scores.flatMap((s) => s.outcomes);
  const byAction = Object.fromEntries(
    UPDATE_ACTIONS.map((a) => {
      const expected = outcomes.filter((o) => o.expected.action === a).length;
      const predicted = outcomes.filter((o) => o.predicted?.action === a).length;
      const correctAsExpected = outcomes.filter((o) => o.expected.action === a && o.correct).length;
      const correctAsPredicted = outcomes.filter((o) => o.predicted?.action === a && o.correct).length;
      return [a, { expected, predicted, correct: correctAsExpected, precision: ratio(correctAsPredicted, predicted), recall: ratio(correctAsExpected, expected) }];
    })
  ) as Record<UpdateAction, ActionStat>;
  const confusion: Summary["confusion"] = {};
  for (const o of outcomes) {
    const row = (confusion[o.expected.action] ??= {});
    const col = o.predicted?.action ?? "none";
    row[col] = (row[col] ?? 0) + 1;
  }
  const correct = outcomes.filter((o) => o.correct).length;
  return {
    cases: scores.length,
    incoming: outcomes.length,
    correct,
    accuracy: ratio(correct, outcomes.length),
    damaging: outcomes.filter((o) => o.damaging).length,
    duplicateLeft: outcomes.filter((o) => o.duplicateLeft).length,
    forgetMissed: outcomes.filter((o) => o.forgetMissed).length,
    parseFailed: scores.filter((s) => s.parseFailed).length,
    formatErrorCases: scores.filter((s) => s.formatErrors.length > 0).length,
    byAction,
    confusion
  };
}
