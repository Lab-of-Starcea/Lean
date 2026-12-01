// 모델 검토자가 Lean Update 골든셋의 결정을 직접 달고, 사람 최종 결정과 일치율을 잰다 (scripts/core/model-review.ts).
//
//   pnpm model-review:update [--cases up-001,...] [--concurrency auto]   (LLM_BACKEND=claude-cli)
//
// 검토자는 사람 결정을 보지 않는다. 결과는 data/runs/model-review/update/<모델>/<id>.json, 이미 있으면 건너뛴다.
// 일치: 새 기억마다 (1) 행동과 대상이 사람 기본 결정과 같음 (2) 사람 기본 결정이나 alsoAccept 중 하나와 같음 (3) 행동만 같음
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { extractJson } from "../../src/modules/extract/lean-v1.ts";
import { buildLeanUpdatePrompt } from "../../src/modules/update/lean.ts";
import type { ExpectedDecision } from "../../src/modules/update/types.ts";
import { concurrencyOf } from "../core/llm.ts";
import { REVIEW_EFFORT, REVIEW_MODEL, markdownSections, reviewDir, reviewerSystem } from "../core/model-review.ts";
import { ROOT, callClaude, loadGoldenUpdateDir, pool, selectCases } from "./common.ts";

const { values: args } = parseArgs({ options: { cases: { type: "string" }, concurrency: { type: "string", default: "auto" } } });
const dir = reviewDir("update");
mkdirSync(dir, { recursive: true });

const SYSTEM = reviewerSystem({
  module: "Lean Update(기억 갱신)",
  task: "새 기억마다 기존 기억과 비교해 add / reinforce / revise / forget / skip 중 하나와 대상 기존 기억을 정한다.",
  labeling: readFileSync(path.join(ROOT, "src/modules/update/LABELING.md"), "utf8"),
  spec: markdownSections("src/modules/update/SPEC.md", ["출력", "골든셋"]),
  output: `JSON만 낸다. 새 기억마다 정확히 하나씩, 주어진 순서대로.
{"expected": [
  {"incoming": "n1", "action": "add", "targets": []},
  {"incoming": "n2", "action": "revise", "targets": ["e3"], "content": "합친 새 문장"},
  {"incoming": "n3", "action": "reinforce", "targets": ["e5"], "alsoAccept": [{"action": "revise", "targets": ["e5"]}]}
], "notes": "판단이 애매했던 점 한두 문장. 없으면 빈 문자열"}`
});

const cases = selectCases(loadGoldenUpdateDir(), args.cases).filter((g) => g.labeledBy === "human");
const todo = cases.filter((g) => !existsSync(path.join(dir, `${g.id}.json`)));
console.log(`Update 사람 검토 ${cases.length}개, 검토자 ${REVIEW_MODEL} 남은 것 ${todo.length}개`);
let failed = 0;
await pool(todo, concurrencyOf(args.concurrency), async (g) => {
  const { user } = buildLeanUpdatePrompt(g.input, "");
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await callClaude({ model: REVIEW_MODEL, effort: REVIEW_EFFORT, system: SYSTEM, user: user.replace(/새 기억마다 결정을 JSON으로 내라\.$/, "최종 정답을 JSON으로 내라."), maxTokens: 16000, thinking: true });
    const parsed = extractJson(r.text) as { expected?: ExpectedDecision[]; notes?: string } | undefined;
    if (parsed && Array.isArray(parsed.expected)) {
      writeFileSync(path.join(dir, `${g.id}.json`), JSON.stringify({ id: g.id, model: REVIEW_MODEL, expected: parsed.expected, notes: parsed.notes ?? "" }, null, 2) + "\n");
      return;
    }
  }
  failed++;
  console.log(`  ${g.id}: 파싱 실패`);
});

// 일치율
const norm = (d: { action: string; targets?: string[] }) => `${d.action}:${[...(d.targets ?? [])].map(String).sort().join(",")}`;
let total = 0, strict = 0, accepted = 0, actionOnly = 0, missing = 0;
const pairs = new Map<string, number>();
for (const g of cases) {
  const file = path.join(dir, `${g.id}.json`);
  if (!existsSync(file)) { missing++; continue; }
  const mine = new Map((JSON.parse(readFileSync(file, "utf8")).expected as ExpectedDecision[]).map((e) => [String(e.incoming), e]));
  for (const h of g.expected) {
    total++;
    const m = mine.get(h.incoming);
    const mk = m ? norm({ action: m.action, targets: m.action === "add" || m.action === "skip" ? [] : m.targets }) : "없음";
    const hk = norm(h);
    if (mk === hk) strict++;
    if (mk === hk || (h.alsoAccept ?? []).some((a) => norm(a) === mk)) accepted++;
    else pairs.set(`사람 ${h.action} → 모델 ${m?.action ?? "없음"}`, (pairs.get(`사람 ${h.action} → 모델 ${m?.action ?? "없음"}`) ?? 0) + 1);
    if (m && m.action === h.action) actionOnly++;
  }
}
const pct = (n: number) => `${((n / Math.max(total, 1)) * 100).toFixed(1)}% (${n}/${total})`;
console.log(`실패 ${failed}, 결과 없는 케이스 ${missing}`);
console.log(`새 기억 ${total}개: 행동·대상 일치 ${pct(strict)}, 사람이 인정하는 답(alsoAccept 포함) ${pct(accepted)}, 행동만 일치 ${pct(actionOnly)}`);
console.log(`불일치 유형: ${[...pairs].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(", ")}`);
