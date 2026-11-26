import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadGoldenDir, validateGoldenCase } from "./golden.ts";
import { checkFormat, isThirdPersonBot, loadRun } from "./run.ts";
import { evaluate } from "./evaluate.ts";
import { buildJudgePrompt, judgeCacheKey, sanitizeJudgeResult } from "./judge.ts";
import type { Judge, JudgeResult } from "./judge.ts";
import { summarizeSplits } from "./score.ts";
import { renderReport } from "./report.ts";

const fx = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures");
const goldens = loadGoldenDir(path.join(fx, "golden")).map((x) => x.golden);
const { meta, outputs } = loadRun(path.join(fx, "runs/fx-run"));

/** fx-001에 대해 정해진 판정을 돌려주는 가짜 판정기 */
function fakeJudge(answers: Record<string, JudgeResult>): Judge & { calls: string[] } {
  const calls: string[] = [];
  return {
    id: "fake",
    calls,
    async judge(req) {
      calls.push(req.golden.id);
      const a = answers[req.golden.id];
      if (!a) throw new Error(`no answer for ${req.golden.id}`);
      return a;
    }
  };
}
const fx001: JudgeResult = {
  matches: [
    { expected: 0, extracted: 0 },
    { expected: 1, extracted: 1 }
  ],
  mustNotHits: [{ mustNot: 0, extracted: 2 }],
  extras: [
    { extracted: 2, verdict: "reject", reason: "할 수 없는 행동" },
    { extracted: 3, verdict: "acceptable", reason: "호칭" }
  ]
};

test("픽스처 골든셋은 형식 검증을 통과한다", () => {
  for (const g of goldens) assert.deepEqual(validateGoldenCase(g), [], g.id);
});

test("형식 검사: 파싱 실패, evidence 누락·구간 밖", () => {
  const g1 = goldens.find((g) => g.id === "fx-001")!;
  const issues = checkFormat(outputs.get("fx-001")!, g1.input.messages);
  assert.deepEqual(
    issues.map((i) => i.kind),
    ["evidence-outside", "evidence-missing"]
  );
  const g3 = goldens.find((g) => g.id === "fx-003")!;
  assert.equal(checkFormat(outputs.get("fx-003")!, g3.input.messages)[0]!.kind, "parse");
});

test("시점 위반: 캐릭터 3인칭 주어만 잡고 호칭은 잡지 않는다", () => {
  assert.equal(isThirdPersonBot("서리는 떡볶이를 만들기로 했다.", "서리"), true);
  assert.equal(isThirdPersonBot("하늘은 서리의 팬이다.", "서리"), true);
  assert.equal(isThirdPersonBot("바다는 나를 '서리야'라고 부른다.", "서리"), false);
  assert.equal(isThirdPersonBot("하늘은 서리태를 좋아한다.", "서리"), false);
});

test("evaluate: 6개 항목 집계 (human 확정 / 전체 참고)", async () => {
  const cacheDir = mkdtempSync(path.join(tmpdir(), "lean-judge-"));
  try {
    const judge = fakeJudge({ "fx-001": fx001 });
    const { scores, judgeLog } = await evaluate(goldens, outputs, { judge, cacheDir });
    // 빈 출력(fx-002)과 파싱 실패(fx-003)는 판정기를 부르지 않는다
    assert.deepEqual(judge.calls, ["fx-001"]);
    assert.deepEqual(
      judgeLog.map((l) => l.status),
      ["judged", "skipped-empty", "skipped-parse"]
    );

    const { human, all } = summarizeSplits(scores);
    assert.equal(human.cases, 1);
    assert.deepEqual([human.recall.num, human.recall.den], [2, 2]);
    assert.deepEqual([human.precision.num, human.precision.den], [3, 4]);
    assert.deepEqual([human.strictPrecision.num, human.strictPrecision.den], [2, 4]);
    assert.deepEqual([human.attribution.num, human.attribution.den], [1, 2]);
    assert.deepEqual([human.importanceInRange.num, human.importanceInRange.den], [1, 2]);
    assert.equal(human.mustNotViolations, 1);
    assert.deepEqual([human.formatIssueRate.num, human.formatIssueRate.den], [2, 4]);
    assert.deepEqual([human.thirdPersonRate.num, human.thirdPersonRate.den], [1, 4]);

    assert.equal(all.cases, 3);
    // 파싱 실패 케이스의 expected는 놓친 것으로 센다
    assert.deepEqual([all.recall.num, all.recall.den], [2, 3]);
    assert.deepEqual([all.parseFailures.num, all.parseFailures.den], [1, 3]);
    assert.deepEqual([all.emptyCaseCorrect.num, all.emptyCaseCorrect.den], [1, 1]);

    const md = renderReport({ meta, judgeId: judge.id, splits: { human, all }, scores, judgeLog, missingOutputs: [] });
    assert.match(md, /확정 \(labeledBy: human\)/);
    assert.match(md, /mustNot 0/);
  } finally {
    rmSync(cacheDir, { recursive: true, force: true });
  }
});

test("판정 캐시: 같은 입력은 재호출하지 않고, 라벨을 고치면 그 케이스만 다시 판정한다", async () => {
  const cacheDir = mkdtempSync(path.join(tmpdir(), "lean-judge-"));
  try {
    const first = fakeJudge({ "fx-001": fx001 });
    await evaluate(goldens, outputs, { judge: first, cacheDir });
    assert.equal(readdirSync(cacheDir).length, 1);

    const second = fakeJudge({ "fx-001": fx001 });
    const r2 = await evaluate(goldens, outputs, { judge: second, cacheDir });
    assert.deepEqual(second.calls, []);
    assert.equal(r2.judgeLog[0]!.status, "cached");

    // 사람 검토로 mustNot이 바뀐 상황
    const reviewed = goldens.map((g) => (g.id === "fx-001" ? { ...g, mustNot: [...g.mustNot, "새 함정"] } : g));
    const third = fakeJudge({ "fx-001": fx001 });
    await evaluate(reviewed, outputs, { judge: third, cacheDir });
    assert.deepEqual(third.calls, ["fx-001"]);
  } finally {
    rmSync(cacheDir, { recursive: true, force: true });
  }
});

test("판정기 없이도 규칙 항목은 나오고, 의미 지표는 판정된 케이스만 센다", async () => {
  const { scores } = await evaluate(goldens, outputs, { judge: null });
  const { all } = summarizeSplits(scores);
  assert.deepEqual(all.unjudgedCases, ["fx-001"]);
  assert.equal(all.judgedCases, 2);
  assert.deepEqual([all.thirdPersonRate.num, all.thirdPersonRate.den], [1, 4]);
});

test("판정 응답 정리: 범위 밖·1:1 위반·누락·mustNot과 acceptable 충돌", () => {
  const { result, warnings } = sanitizeJudgeResult(
    {
      matches: [
        { expected: 0, extracted: 0 },
        { expected: 0, extracted: 1 },
        { expected: 9, extracted: 2 }
      ],
      mustNotHits: [{ mustNot: 0, extracted: 1 }],
      extras: [
        { extracted: 0, verdict: "acceptable", reason: "이미 매칭됨" },
        { extracted: 1, verdict: "acceptable", reason: "괜찮음" }
      ]
    },
    { expected: 1, mustNot: 1, extracted: 3 }
  );
  assert.deepEqual(result.matches, [{ expected: 0, extracted: 0 }]);
  assert.deepEqual(
    result.extras.map((x) => [x.extracted, x.verdict]),
    [
      [1, "reject"],
      [2, "reject"]
    ]
  );
  assert.ok(warnings.length >= 4);
});

test("판정 프롬프트와 캐시 키", () => {
  const g = goldens.find((x) => x.id === "fx-001")!;
  const req = { golden: g, memories: outputs.get("fx-001")!.output!.memories };
  const p = buildJudgePrompt(req);
  assert.match(p, /\[f1\] 하늘 \[LV\.5\] \[test:haneul\]/);
  assert.match(p, /<mustNot>\n0\. 내가 바다에게/);
  assert.equal(judgeCacheKey("a", req), judgeCacheKey("a", req));
  assert.notEqual(judgeCacheKey("a", req), judgeCacheKey("b", req));
});

test("채점 제외 필드: evidence를 빼면 evidence 형식 오류를 세지 않고, category를 빼면 값 검사를 하지 않는다", async () => {
  const g1 = goldens.find((g) => g.id === "fx-001")!;
  const run = outputs.get("fx-001")!;
  assert.deepEqual(checkFormat(run, g1.input.messages, ["evidence"]), []);
  const badCategory = {
    ...run,
    output: { memories: run.output!.memories.map((m) => ({ ...m, category: "unknown" as never, evidence: ["f1"] })) }
  };
  assert.equal(checkFormat(badCategory, g1.input.messages).filter((i) => i.kind === "shape").length, 4);
  assert.deepEqual(checkFormat(badCategory, g1.input.messages, ["category"]), []);

  const { scores } = await evaluate(goldens, outputs, { judge: null, unscoredFields: ["evidence", "category"] });
  const { all } = summarizeSplits(scores);
  assert.deepEqual([all.formatIssueRate.num, all.formatIssueRate.den], [0, 4]);
  // 시점 위반·파싱 실패는 그대로 센다
  assert.equal(all.thirdPersonRate.num, 1);
  assert.equal(all.parseFailures.num, 1);
});
