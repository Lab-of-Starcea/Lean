// Lean Update 골든셋 정답 초안을 Claude로 단다. 결과는 labeledBy "draft"이고, 사람이 검토해야 "human"이 된다.
//
//   pnpm draft:update [--model claude-opus-5-5] [--cases up-001,...] [--concurrency 3] [--force]
//
// 판단 기준은 src/modules/update/LABELING.md 전문을 그대로 넣는다. expected가 이미 있는 케이스는 건너뛴다(--force면 draft만 다시).
import Anthropic from "@anthropic-ai/sdk";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { extractJson } from "../../src/modules/extract/lean-v1.ts";
import { buildLeanUpdatePrompt } from "../../src/modules/update/lean.ts";
import { formatErrors } from "../../src/modules/update/score.ts";
import type { ExpectedDecision, GoldenUpdateCase } from "../../src/modules/update/types.ts";
import { GOLDEN_DIR, ROOT, callClaude, loadGoldenUpdateDir, pool, selectCases } from "./common.ts";

const { values: args } = parseArgs({
  options: {
    model: { type: "string", default: "claude-opus-5-5" },
    cases: { type: "string" },
    concurrency: { type: "string", default: "3" },
    force: { type: "boolean", default: false }
  }
});

const labeling = readFileSync(path.join(ROOT, "src/modules/update/LABELING.md"), "utf8");
const SYSTEM = `너는 Lean Update 골든셋의 정답 초안을 다는 라벨러다. 아래 라벨링 가이드를 그대로 따른다.

${labeling}

## 출력

JSON만 낸다. 새 기억마다 정확히 하나씩, 주어진 순서대로.
{"expected": [
  {"incoming": "n1", "action": "add", "targets": []},
  {"incoming": "n2", "action": "revise", "targets": ["e3"], "content": "합친 새 문장"},
  {"incoming": "n3", "action": "reinforce", "targets": ["e5"], "alsoAccept": [{"action": "revise", "targets": ["e5"]}]}
], "notes": "판단이 애매했던 점 한두 문장. 없으면 빈 문자열"}`;

const client = new Anthropic({ maxRetries: 4 });
const todo = selectCases(loadGoldenUpdateDir(), args.cases).filter(
  (g) => g.labeledBy === "draft" && (args.force || g.expected.length === 0)
);
console.log(`초안 대상 ${todo.length}개`);

await pool(todo, Number(args.concurrency), async (g) => {
  const { user } = buildLeanUpdatePrompt(g.input, "");
  const r = await callClaude(client, { model: args.model!, system: SYSTEM, user: user.replace(/새 기억마다 결정을 JSON으로 내라\.$/, "정답 초안을 JSON으로 내라."), maxTokens: 16000, thinking: true });
  const parsed = extractJson(r.text) as { expected?: ExpectedDecision[]; notes?: string } | undefined;
  if (!parsed || !Array.isArray(parsed.expected)) {
    console.log(`  ${g.id}: 파싱 실패 [${r.stopReason}]`);
    return;
  }
  const expected = parsed.expected.map((e) => ({
    incoming: String(e.incoming),
    action: e.action,
    targets: e.action === "add" || e.action === "skip" ? [] : (e.targets ?? []).map(String),
    ...(e.action === "revise" && e.content ? { content: e.content } : {}),
    ...(e.alsoAccept?.length ? { alsoAccept: e.alsoAccept } : {})
  }));
  const errors = formatErrors(g, { decisions: expected });
  const next: GoldenUpdateCase = { ...g, expected, notes: [parsed.notes?.trim(), errors.length ? `초안 형식 오류: ${errors.join("; ")}` : ""].filter(Boolean).join(" ") || undefined };
  writeFileSync(path.join(GOLDEN_DIR, `${g.id}.json`), JSON.stringify(next, null, 2) + "\n");
  const counts = expected.reduce<Record<string, number>>((acc, e) => ((acc[e.action] = (acc[e.action] ?? 0) + 1), acc), {});
  console.log(`  ${g.id}: ${Object.entries(counts).map(([a, n]) => `${a} ${n}`).join(", ")}${errors.length ? ` (형식 오류 ${errors.length})` : ""}`);
});
