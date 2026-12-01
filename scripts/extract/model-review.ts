// 모델 검토자가 Lean Extract 골든셋의 첫 초안을 검토하고, 사람 최종과 비교할 실행 결과 두 개를 만든다 (scripts/core/model-review.ts).
//
//   pnpm model-review:extract   (LLM_BACKEND=claude-cli)
//
// 초안: data/golden/extract-review.md (2026-11-28 첫 초안 40개를 모은 검토용 문서). 사람 최종은 data/golden/extract의 human 케이스.
// 검토자는 사람 최종을 보지 않는다. 결과는 data/runs/model-review/extract/<모델>/<id>.json, 이미 있으면 건너뛴다.
// 비교용 실행 결과(채점은 score:extract, 기존 판정기):
//   data/runs/extract/model-review-draft__extract40        초안을 그대로 둔 경우
//   data/runs/extract/model-review-<모델>__extract40        검토자 최종
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { extractJson, formatKst } from "../../src/modules/extract/lean-v1.ts";
import type { GoldenCase } from "../../src/modules/extract/types.ts";
import { concurrencyOf } from "../core/llm.ts";
import { REVIEW_EFFORT, REVIEW_MODEL, ROOT, markdownSections, reviewDir, reviewerSystem } from "../core/model-review.ts";
import { callClaude, pool } from "../update/common.ts";

const { values: args } = parseArgs({ options: { concurrency: { type: "string", default: "auto" } } });
const dir = reviewDir("extract");
mkdirSync(dir, { recursive: true });

type DraftMemory = { subject: string; content: string; importanceRange: [number, number] };
type Draft = { id: string; expected: DraftMemory[]; mustNot: string[]; memo: string };

/** extract-review.md → 케이스별 초안 */
function parseDrafts(md: string): Draft[] {
  const out: Draft[] = [];
  for (const block of md.split(/\n(?=## me-\d{3} )/).slice(1)) {
    const id = block.match(/^## (me-\d{3})/)![1]!;
    const sec = (title: string) => block.split(`### ${title}`)[1]?.split(/\n### |\n<details>/)[0] ?? "";
    const expected: DraftMemory[] = [];
    for (const m of sec("초안 정답 (expected)").matchAll(/^- \[ \] \*\*(.+?)\*\* · 중요도 (\d)~(\d) · (.+)$/gm)) {
      expected.push({ subject: m[1]!, importanceRange: [Number(m[2]), Number(m[3])], content: m[4]!.trim() });
    }
    const mustText = sec("함정 (mustNot)");
    const mustNot = [...mustText.matchAll(/^- \[ \] (.+)$/gm)].map((m) => m[1]!.trim());
    const memo = (mustText.match(/^> 메모: (.+)$/m)?.[1] ?? "").trim();
    out.push({ id, expected, mustNot, memo });
  }
  return out;
}

const drafts = parseDrafts(readFileSync(path.join(ROOT, "data/golden/extract-review.md"), "utf8"));
const goldenOf = (id: string) => {
  const f = path.join(ROOT, "data/golden/extract", `${id}.json`);
  return existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")) as GoldenCase) : null;
};
// 사람 최종이 있는 케이스만 (제외된 케이스는 data/golden/extract-excluded)
const cases = drafts.flatMap((d) => {
  const g = goldenOf(d.id);
  return g && g.labeledBy === "human" ? [{ d, g }] : [];
});

const SYSTEM = reviewerSystem({
  module: "Lean Extract(기억 추출)",
  task: "AI 라벨러가 단 초안(기대 기억, 함정)을 보고, 틀린 것만 고쳐서 최종 라벨을 낸다. 맞는 것은 그대로 둔다. 빠진 기억은 더하고, 기억하면 안 되는 것은 빼고, 문장과 중요도가 틀리면 고친다.",
  labeling: readFileSync(path.join(ROOT, "src/modules/extract/LABELING.md"), "utf8"),
  spec: markdownSections("src/modules/extract/SPEC.md", ["기억해야 하는 것 / 하면 안 되는 것", "골든셋 형식"]),
  output: `JSON만 낸다. 최종 라벨 전체를 낸다(고치지 않은 것도). 기억할 것이 없는 구간이면 expected는 빈 배열.
subject는 대화에 나온 사람 이름 그대로, 대화방 전체에 대한 기억이면 "채널".
{"expected": [{"subject": "이름", "content": "기억 문장", "importanceRange": [2, 3]}], "mustNot": ["함정"], "notes": "초안에서 고친 점 요약. 그대로면 빈 문자열"}`
});

const show = (d: Draft) =>
  [
    "## 초안 기대 기억",
    d.expected.length ? d.expected.map((m, i) => `${i + 1}. [${m.subject}] 중요도 ${m.importanceRange[0]}~${m.importanceRange[1]} · ${m.content}`).join("\n") : "(없음 — 기억할 것이 없는 구간)",
    "## 초안 함정",
    d.mustNot.map((s) => `- ${s}`).join("\n") || "(없음)",
    d.memo ? `## 라벨러 메모\n${d.memo}` : ""
  ].filter(Boolean).join("\n\n");

const todo = cases.filter(({ d }) => !existsSync(path.join(dir, `${d.id}.json`)));
console.log(`초안 ${drafts.length}개 중 사람 최종이 있는 것 ${cases.length}개, 검토자 ${REVIEW_MODEL} 남은 것 ${todo.length}개`);
let failed = 0;
await pool(todo, concurrencyOf(args.concurrency), async ({ d, g }) => {
  const lines = g.input.messages.map((m) => `${formatKst(m.createdAt)} | ${m.role === "assistant" ? `나(${g.input.bot.name})` : m.author}: ${m.content.replace(/\r?\n/g, " ⏎ ")}`);
  const user = `나: ${g.input.bot.name}\n\n## 대화 구간 (${lines.length}개)\n${lines.join("\n")}\n\n${show(d)}\n\n틀린 것만 고쳐서 최종 라벨을 JSON으로 내라.`;
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await callClaude({ model: REVIEW_MODEL, effort: REVIEW_EFFORT, system: SYSTEM, user, maxTokens: 16000, thinking: true });
    const parsed = extractJson(r.text) as { expected?: DraftMemory[]; mustNot?: string[]; notes?: string } | undefined;
    if (parsed && Array.isArray(parsed.expected)) {
      writeFileSync(path.join(dir, `${d.id}.json`), JSON.stringify({ id: d.id, model: REVIEW_MODEL, draft: d, expected: parsed.expected, mustNot: parsed.mustNot ?? [], notes: parsed.notes ?? "" }, null, 2) + "\n");
      return;
    }
  }
  failed++;
  console.log(`  ${d.id}: 파싱 실패`);
});

// 비교용 실행 결과 두 개 (초안 그대로, 검토자 최종)
function writeRun(runId: string, system: string, pick: (d: Draft, review: { expected: DraftMemory[] } | null) => DraftMemory[] | null) {
  const runDir = path.join(ROOT, "data/runs/extract", runId);
  mkdirSync(path.join(runDir, "outputs"), { recursive: true });
  writeFileSync(path.join(runDir, "meta.json"), JSON.stringify({ runId, system, model: system === "draft" ? "claude-opus (2026-11-28 초안)" : REVIEW_MODEL, promptVersion: "model-review", createdAt: new Date().toISOString(), unscoredFields: ["evidence", "category"] }, null, 2));
  let n = 0;
  for (const { d, g } of cases) {
    const file = path.join(dir, `${d.id}.json`);
    const review = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
    const mems = pick(d, review);
    if (!mems) continue;
    const people = new Map(g.input.messages.filter((m) => m.role === "user" && m.userKey).map((m) => [m.author, m.userKey!]));
    const memories = mems.map((m) => {
      const userKey = people.get(m.subject);
      return {
        subject: userKey ? { kind: "user" as const, userKey } : { kind: "channel" as const },
        content: m.content,
        category: "event" as const,
        importance: Math.round((m.importanceRange[0] + m.importanceRange[1]) / 2) as 1 | 2 | 3 | 4 | 5,
        evidence: []
      };
    });
    writeFileSync(path.join(runDir, "outputs", `${d.id}.json`), JSON.stringify({ caseId: d.id, raw: "", output: { memories } }, null, 2));
    n++;
  }
  return n;
}
const nDraft = writeRun("model-review-draft__extract40", "draft", (d) => d.expected);
const nModel = writeRun(`model-review-${REVIEW_MODEL}__extract40`, REVIEW_MODEL, (_d, r) => r?.expected ?? null);
const ids = cases.map(({ d }) => d.id).join(",");
console.log(`실패 ${failed}. 실행 결과: 초안 ${nDraft}개, 검토자 ${nModel}개`);
console.log(`채점: pnpm score:extract model-review-draft__extract40 --cases ${ids}`);
console.log(`      pnpm score:extract model-review-${REVIEW_MODEL}__extract40 --cases ${ids}`);
