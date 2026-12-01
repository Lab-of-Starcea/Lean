// Lean Extract 골든셋 정답 초안을 Claude로 단다. 결과는 labeledBy "draft"이고, 사람이 검토해야 "human"이 된다.
//
//   pnpm draft:extract [--model claude-opus-5-5] [--cases me-105,...] [--concurrency auto] [--force]
//
// 판단 기준은 src/modules/extract/LABELING.md 전문을 그대로 넣는다. 구간은 lean-v1과 같은 형식(m번호, u번호)으로 보여 주고
// 응답의 번호를 실제 메시지 id, userKey로 되돌린다.
// 빈 배열도 정답일 수 있어서, 초안을 이미 달았는지는 notes로 판단한다: notes가 없는 draft만 처리한다(--force면 draft 전부 다시).
import { writeFileSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { loadGoldenDir, validateGoldenCase } from "../../src/modules/extract/golden.ts";
import { buildLeanV1Prompt, extractJson } from "../../src/modules/extract/lean-v1.ts";
import type { GoldenCase } from "../../src/modules/extract/types.ts";
import { concurrencyOf } from "../core/llm.ts";
import { ROOT, callClaude, pool } from "../update/common.ts";

const GOLDEN_DIR = path.resolve(process.env.GOLDEN_DIR ?? path.join(ROOT, "data/golden/extract"));

const { values: args } = parseArgs({
  options: {
    model: { type: "string", default: "claude-opus-5-5" },
    cases: { type: "string" },
    concurrency: { type: "string", default: "auto" },
    force: { type: "boolean", default: false }
  }
});

const labeling = readFileSync(path.join(ROOT, "src/modules/extract/LABELING.md"), "utf8");
const SYSTEM = `너는 Lean Extract 골든셋의 정답 초안을 다는 라벨러다. 아래 라벨링 가이드를 그대로 따른다. 사람이 이 초안을 검토하므로, 판단이 애매한 것은 notes에 이유를 적는다.

${labeling}

## 입력 표기

- 각 줄은 \`m번호 | 시각(한국 시간) | 화자: 내용\` 이다. 사용자는 \`u1\`처럼 화자 번호와 표시 이름(고정 가명)으로 보인다. \`나(…)\`는 캐릭터 자신이다.
- content에서 사용자는 표시 이름(가명)으로 부르고, 캐릭터 자신은 "나"로 쓴다. 화자 번호·메시지 번호는 content에 쓰지 않는다.

## 출력

JSON만 낸다.
{"expected": [
  {"subject": "u1", "content": "하늘은 고양이를 두 마리 키운다.", "importanceRange": [3, 4], "evidence": ["m4"]},
  {"subject": null, "content": "채널 공유 사건 문장", "importanceRange": [3, 3], "evidence": ["m10", "m12"]}
], "mustNot": ["뽑으면 안 되는 함정을 짧게"], "notes": "판단이 애매했던 점 한두 문장. 없으면 빈 문자열"}
subject는 그 사실의 주인공 사용자의 화자 번호, 채널 전체면 null. 기억할 것이 없으면 expected는 빈 배열이다.`;

let cases = loadGoldenDir(GOLDEN_DIR).map((x) => x.golden);
if (args.cases) {
  const wanted = new Set(args.cases.split(","));
  cases = cases.filter((c) => wanted.has(c.id));
}
const todo = cases.filter((g) => g.labeledBy === "draft" && (args.force || g.notes === undefined));
console.log(`초안 대상 ${todo.length}개`);

type Raw = { expected?: Array<{ subject?: string | null; content?: string; importanceRange?: number[]; evidence?: string[] }>; mustNot?: string[]; notes?: string };

let failed = 0;
await pool(todo, concurrencyOf(args.concurrency), async (g) => {
  const { user, refs } = buildLeanV1Prompt(g.input, "");
  const r = await callClaude({
    model: args.model!,
    system: SYSTEM,
    user: user.replace(/이 구간에서 기억할 것을 JSON으로 내라\.$/, "이 구간의 정답 초안을 JSON으로 내라."),
    maxTokens: 16000,
    thinking: true
  });
  const parsed = extractJson(r.text) as Raw | undefined;
  if (!parsed || !Array.isArray(parsed.expected)) {
    failed++;
    console.log(`  ${g.id}: 파싱 실패 [${r.stopReason}]`);
    return;
  }
  const expected: GoldenCase["expected"] = parsed.expected.map((e) => {
    const evidence = (e.evidence ?? []).map((m) => refs.messageIds.get(String(m))).filter((x): x is string => Boolean(x));
    const range = (e.importanceRange ?? [3, 3]).map(Number);
    return {
      subjectUserKey: e.subject ? refs.speakers.get(String(e.subject)) ?? String(e.subject) : null,
      content: String(e.content ?? "").trim(),
      importanceRange: [range[0] ?? 3, range[1] ?? range[0] ?? 3] as [number, number],
      ...(evidence.length ? { evidence } : {})
    };
  });
  const next: GoldenCase = {
    ...g,
    expected,
    mustNot: (parsed.mustNot ?? []).map(String).filter((s) => s.trim() !== ""),
    labeledBy: "draft"
  };
  const errors = validateGoldenCase(next);
  next.notes = [`초안(${args.model}).`, parsed.notes?.trim(), errors.length ? `초안 형식 오류: ${errors.join("; ")}` : ""].filter(Boolean).join(" ");
  writeFileSync(path.join(GOLDEN_DIR, `${g.id}.json`), JSON.stringify(next, null, 2) + "\n");
  console.log(`  ${g.id}: 기대 ${expected.length}, 함정 ${next.mustNot.length}${errors.length ? ` (형식 오류 ${errors.length})` : ""}`);
});
console.log(`완료. 파싱 실패 ${failed}개`);
