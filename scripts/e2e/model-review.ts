// Mythos 5.2 검토 (CLAUDE.md 2026-11-30 결정을 끝에서 끝까지 평가에도 적용). SPEC.md "골든셋" 5, "채점" 1.
//
//   pnpm model-review:e2e --stage labels [--cases holdout]   정답 사실 검토 → labeledBy "model-review". 필수를 바꾼 케이스는 사람이 본다
//   pnpm model-review:e2e --stage verdicts                     stale, false 판정 검토 (아직 검토 안 한 것만)
//   공통: [--concurrency auto] [--force]. 모델은 REVIEW_MODEL, REVIEW_EFFORT (기본 claude-opus-5-5, high, claude -p)
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { formatExpected, formatMemories, formatPoint, parseFacts, parseVerdicts, reviewSystem, verdictReviewSystem } from "../../src/e2e/label.ts";
import type { E2ECase } from "../../src/e2e/types.ts";
import { concurrencyOf, isFatalLlmError } from "../core/llm.ts";
import { REVIEW_EFFORT, REVIEW_MODEL } from "../core/model-review.ts";
import { BOT, GOLDEN_DIR, LABELING_FILE, callClaude, collectPeople, historyFor, historyIds, loadCases, loadRawWindows, loadVerdicts, pool, saveCase, saveVerdicts, selectCases } from "./common.ts";

const { values: args } = parseArgs({
  options: {
    stage: { type: "string" },
    cases: { type: "string" },
    concurrency: { type: "string", default: "auto" },
    force: { type: "boolean", default: false }
  }
});
const labeling = readFileSync(LABELING_FILE, "utf8");
const now = () => new Date().toISOString();

if (args.stage === "labels") {
  const todo = selectCases(loadCases(), args.cases ?? "holdout").filter((c) => c.labeledBy === "consensus" || (args.force && c.labeledBy === "model-review"));
  console.log(`정답 검토 ${todo.length}개 (${REVIEW_MODEL})`);
  let changed = 0, reqChanged = 0, failed = 0;
  await pool(todo, concurrencyOf(args.concurrency), async (c) => {
    const before = c.labels?.modelReview?.before ?? c.expected;
    const user = `${formatPoint(c, historyFor(c).text, BOT)}\n\n## 지금 정답\n\n${formatExpected(before)}\n\n검토한 최종 정답을 JSON으로 내라.`;
    try {
      let parsed = null;
      for (let attempt = 0; attempt < 2 && !parsed; attempt++) {
        const r = await callClaude({ model: REVIEW_MODEL, effort: REVIEW_EFFORT, system: reviewSystem(labeling), user, maxTokens: 16000, thinking: true });
        parsed = parseFacts(r.text, historyIds(c));
      }
      if (!parsed) return void (failed++, console.log(`  ${c.id}: 파싱 실패`));
      const isChanged = JSON.stringify(parsed.expected) !== JSON.stringify(before);
      const required = parsed.requiredChanged ?? parsed.expected.required.length !== before.required.length;
      if (isChanged) changed++;
      if (required) reqChanged++;
      const next: E2ECase = {
        ...c,
        expected: parsed.expected,
        labels: { ...c.labels, modelReview: { model: REVIEW_MODEL, before, changed: isChanged, requiredChanged: required, notes: parsed.notes, reviewedAt: now() } },
        labeledBy: "model-review"
      };
      saveCase(GOLDEN_DIR, next);
      console.log(`  ${c.id}: ${required ? "필수 바뀜 (사람 확인)" : isChanged ? "다듬음" : "그대로"}`);
    } catch (error) {
      if (isFatalLlmError(error)) throw error;
      failed++;
      console.log(`  ${c.id}: 실패 ${String(error).slice(0, 200)}`);
    }
  });
  console.log(`완료. 바꾼 케이스 ${changed}, 필수를 바꾼 케이스 ${reqChanged} (사람 확인 대상), 실패 ${failed}`);
} else if (args.stage === "verdicts") {
  const names = new Map(collectPeople(loadRawWindows()).map((p) => [p.userKey, p.name]));
  const cases = selectCases(loadCases(), args.cases);
  const jobs = cases.flatMap((c) => {
    const v = loadVerdicts(c.id);
    const keys = Object.values(v.verdicts).filter((x) => (x.verdict === "stale" || x.verdict === "false" || x.review?.before === "stale" || x.review?.before === "false") && (args.force || !x.review)).map((x) => x.key);
    return keys.length ? [{ c, keys }] : [];
  });
  console.log(`틀린 기억 판정 검토: 케이스 ${jobs.length}개, 기억 ${jobs.reduce((s, j) => s + j.keys.length, 0)}개 (${REVIEW_MODEL})`);
  let changed = 0, failed = 0;
  await pool(jobs, concurrencyOf(args.concurrency), async ({ c, keys }) => {
    const file = loadVerdicts(c.id);
    const listed = keys.map((k, i) => ({ ...file.verdicts[k]!, id: `m${i + 1}`, key: k }));
    const shown = listed.map((l) => `${formatMemories([l], names)}\n  채점 모델 판정: ${l.review?.before ?? l.verdict} (${l.why})`).join("\n");
    const user = `${formatPoint(c, historyFor(c).text, BOT)}\n\n## 정답 사실\n\n${formatExpected(c.expected)}\n\n## 검토할 기억\n\n${shown}\n\n기억마다 최종 판정을 JSON으로 내라.`;
    try {
      let parsed = null;
      for (let attempt = 0; attempt < 2 && !parsed; attempt++) {
        const r = await callClaude({ model: REVIEW_MODEL, effort: REVIEW_EFFORT, system: verdictReviewSystem(labeling), user, maxTokens: 8000, thinking: true });
        parsed = parseVerdicts(r.text, new Set(listed.map((l) => l.id)));
      }
      if (!parsed) return void (failed++, console.log(`  ${c.id}: 파싱 실패`));
      const known = new Set([...c.expected.required, ...c.expected.allowed, ...c.expected.stale].map((f) => f.id));
      for (const l of listed) {
        const v = parsed.get(l.id)!;
        const before = l.review?.before ?? l.verdict;
        const isChanged = v.verdict !== before;
        if (isChanged) changed++;
        file.verdicts[l.key] = { ...file.verdicts[l.key]!, verdict: v.verdict, facts: v.facts.filter((f) => known.has(f)), review: { model: REVIEW_MODEL, before, changed: isChanged, why: v.why, reviewedAt: now() } };
      }
      saveVerdicts(file);
    } catch (error) {
      if (isFatalLlmError(error)) throw error;
      failed++;
      console.log(`  ${c.id}: 실패 ${String(error).slice(0, 200)}`);
    }
  });
  console.log(`완료. 판정을 바꾼 기억 ${changed}, 실패 ${failed}`);
} else {
  throw new Error("--stage labels|verdicts");
}
