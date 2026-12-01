// 꺼낸 기억 판정. SPEC.md "채점" 1, LABELING.md "꺼낸 기억 판정 기준".
//
//   pnpm judge:e2e <runId> [<runId> ...] [--model claude-opus-5-5] [--concurrency auto]
//
// 여러 실행이 꺼낸 기억을 케이스마다 모아(같은 주인과 내용은 한 번) 시스템 이름 없이 섞어서 판정한다.
// 결과는 data/golden/e2e-verdicts/<케이스>.json에 기억별로 쌓이고, 이미 판정한 기억은 다시 부르지 않는다.
// 골든셋 정답이 바뀌면(검토 뒤) --force로 그 케이스 판정을 새로 단다.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { formatExpected, formatMemories, formatPoint, parseVerdicts, verdictSystem } from "../../src/e2e/label.ts";
import { memoryKey } from "../../src/e2e/score.ts";
import type { E2ECaseOutput, MemoryVerdict, RecalledMemory } from "../../src/e2e/types.ts";
import { seededRandom, shuffle } from "../../src/modules/extract/windows.ts";
import { concurrencyOf, isFatalLlmError } from "../core/llm.ts";
import { BOT, LABELING_FILE, RUNS_DIR, VERDICT_DIR, callClaude, collectPeople, historyFor, loadCases, loadRawWindows, loadVerdicts, pool } from "./common.ts";

const { values: args, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    model: { type: "string", default: "claude-opus-5-5" },
    concurrency: { type: "string", default: "auto" },
    force: { type: "boolean", default: false }
  }
});
if (!positionals.length) throw new Error("runId를 하나 이상 주세요");
const labeling = readFileSync(LABELING_FILE, "utf8");
const names = new Map(collectPeople(loadRawWindows()).map((p) => [p.userKey, p.name]));
mkdirSync(VERDICT_DIR, { recursive: true });

// 케이스마다 꺼낸 기억 모으기
const pooled = new Map<string, Map<string, RecalledMemory>>();
for (const runId of positionals) {
  const dir = path.join(RUNS_DIR, runId, "outputs");
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".json"))) {
    const out = JSON.parse(readFileSync(path.join(dir, f), "utf8")) as E2ECaseOutput;
    const m = pooled.get(out.caseId) ?? new Map<string, RecalledMemory>();
    for (const r of out.recalled ?? []) m.set(memoryKey(r.subject, r.content), r);
    pooled.set(out.caseId, m);
  }
}
const cases = loadCases().filter((c) => pooled.has(c.id));
type Job = { caseId: string; items: Array<{ key: string; m: RecalledMemory }> };
const jobs: Job[] = [];
for (const c of cases) {
  const have = args.force ? {} : loadVerdicts(c.id).verdicts;
  const items = [...pooled.get(c.id)!].filter(([k]) => !have[k]).map(([key, m]) => ({ key, m }));
  if (items.length) jobs.push({ caseId: c.id, items: shuffle(items, seededRandom(items.length + Number(c.id.slice(-3)))) });
}
console.log(`케이스 ${cases.length}개 중 판정할 케이스 ${jobs.length}개, 기억 ${jobs.reduce((s, j) => s + j.items.length, 0)}개`);

const byId = new Map(cases.map((c) => [c.id, c]));
let failed = 0;
await pool(jobs, concurrencyOf(args.concurrency), async (j) => {
  const c = byId.get(j.caseId)!;
  const listed = j.items.map((it, i) => ({ id: `m${i + 1}`, subject: it.m.subject, content: it.m.content, key: it.key }));
  const user = `${formatPoint(c, historyFor(c).text, BOT)}\n\n## 정답 사실\n\n${formatExpected(c.expected)}\n\n## 꺼낸 기억 (id | 주인 | 내용)\n\n${formatMemories(listed, names)}\n\n기억마다 판정을 JSON으로 내라.`;
  try {
    let parsed = null;
    for (let attempt = 0; attempt < 2 && !parsed; attempt++) {
      const r = await callClaude({ model: args.model!, system: verdictSystem(labeling), user, maxTokens: 16000, thinking: true });
      parsed = parseVerdicts(r.text, new Set(listed.map((l) => l.id)));
    }
    if (!parsed) return void (failed++, console.log(`  ${c.id}: 파싱 실패`));
    const file = loadVerdicts(c.id);
    if (args.force) file.verdicts = {};
    for (const l of listed) {
      const v = parsed.get(l.id)!;
      const known = new Set([...c.expected.required, ...c.expected.allowed, ...c.expected.stale].map((f) => f.id));
      file.verdicts[l.key] = { key: l.key, subject: l.subject, content: l.content, verdict: v.verdict, facts: v.facts.filter((f) => known.has(f)), why: v.why, model: args.model! } satisfies MemoryVerdict;
    }
    writeFileSync(path.join(VERDICT_DIR, `${c.id}.json`), JSON.stringify(file, null, 2) + "\n");
    const count = (x: string) => [...parsed.values()].filter((v) => v.verdict === x).length;
    console.log(`  ${c.id}: 필수 ${count("required")}, 허용 ${count("allowed")}, 옛 ${count("stale")}, 틀림 ${count("false")}, 무관 ${count("irrelevant")}`);
  } catch (error) {
    if (isFatalLlmError(error)) throw error;
    failed++;
    console.log(`  ${c.id}: 실패 ${String(error).slice(0, 200)}`);
  }
});
console.log(`완료. 실패 ${failed}. 옛 정보와 틀림 판정 검토: pnpm model-review:e2e --stage verdicts`);
