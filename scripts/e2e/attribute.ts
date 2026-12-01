// 단계별 원인. SPEC.md "채점" 2.
//
//   pnpm attribute:e2e --store lean|erica|<저장소 실행 이름> [--cases dev|holdout|...] [--model claude-opus-5-5] [--concurrency auto] [--force]
//
// 케이스마다 필수 사실과 옛 사실이 저장소의 어느 기억에 있는지 찾는다. 검색기와 상관없이 저장소마다 한 번만 돈다.
// - 지금 보이는 active 기억(v번호)에 있으면, 놓쳤을 때 원인은 검색
// - 지금은 지워졌거나 바뀐 지난 기억(h번호)에만 있으면 갱신
// - 어디에도 없으면 추출
// 출력: data/runs/e2e/attribution/<저장소>/<케이스>.json. score:e2e가 실행의 저장소에 맞춰 읽는다.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { ATTRIBUTE_SYSTEM, formatMemories, parseAttribution } from "../../src/e2e/label.ts";
import type { E2ECase, StoreAudit } from "../../src/e2e/types.ts";
import type { MemorySubject } from "../../src/modules/extract/types.ts";
import { formatKst } from "../../src/modules/extract/lean-v1.ts";
import { isVisible } from "../../src/modules/recall/store.ts";
import { concurrencyOf, isFatalLlmError } from "../core/llm.ts";
import { RUNS_DIR, callClaude, collectPeople, loadCases, loadRawWindows, loadStore, pool, selectCases, storeRunOf } from "./common.ts";

const { values: args } = parseArgs({
  options: {
    store: { type: "string", default: "lean" },
    cases: { type: "string" },
    model: { type: "string", default: "claude-opus-5-5" },
    concurrency: { type: "string", default: "auto" },
    force: { type: "boolean", default: false }
  }
});
const storeRun = storeRunOf(args.store!);
const outDir = path.join(RUNS_DIR, "attribution", storeRun);
mkdirSync(outDir, { recursive: true });
const store = loadStore(storeRun);
const names = new Map(collectPeople(loadRawWindows()).map((p) => [p.userKey, p.name]));

function memoriesAt(c: E2ECase) {
  const t = c.point.now;
  const nowList: Array<{ id: string; gid: string; subject: MemorySubject; content: string }> = [];
  const pastList: typeof nowList = [];
  for (const m of [...store].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.gid.localeCompare(b.gid))) {
    if (!(m.createdAt < t) || !isVisible(m, c.point.chatId, c.point.speaker.userKey)) continue;
    const state = [...m.history].reverse().find((h) => h.at < t);
    if (!state) continue;
    if (state.status === "active") nowList.push({ id: `v${nowList.length + 1}`, gid: m.gid, subject: m.subject, content: m.content });
    else pastList.push({ id: `h${pastList.length + 1}`, gid: m.gid, subject: m.subject, content: `${m.content} (${state.status === "forgotten" ? "지움" : "다른 기억으로 바뀜"}, ${formatKst(state.at).slice(0, 10)})` });
  }
  return { nowList, pastList };
}

const cases = selectCases(loadCases(), args.cases).filter((c) => c.expected.required.length + c.expected.stale.length > 0);
const todo = cases.filter((c) => args.force || !existsSync(path.join(outDir, `${c.id}.json`)));
console.log(`${storeRun}: 사실 있는 케이스 ${cases.length}개 중 ${todo.length}개 실행`);
let failed = 0;
await pool(todo, concurrencyOf(args.concurrency), async (c) => {
  const { nowList, pastList } = memoriesAt(c);
  const facts = [...c.expected.required.map((f) => `${f.id}: ${f.text}`), ...c.expected.stale.map((s) => `${s.id}: ${s.text}`)];
  const ids = new Set([...c.expected.required, ...c.expected.stale].map((f) => f.id));
  const user = `## 찾을 사실\n\n${facts.join("\n")}\n\n## 지금 기억 (id | 주인 | 내용)\n\n${formatMemories(nowList, names)}\n\n## 지난 기억\n\n${formatMemories(pastList, names)}\n\n사실마다 담은 기억 id를 JSON으로 내라.`;
  try {
    let parsed = null;
    for (let attempt = 0; attempt < 2 && !parsed; attempt++) {
      const r = await callClaude({ model: args.model!, system: ATTRIBUTE_SYSTEM, user, maxTokens: 8000, thinking: true });
      parsed = parseAttribution(r.text, ids);
    }
    if (!parsed) return void (failed++, console.log(`  ${c.id}: 파싱 실패`));
    const audit: StoreAudit = {
      caseId: c.id,
      store: storeRun,
      model: args.model!,
      facts: Object.fromEntries(parsed),
      memories: Object.fromEntries([...nowList, ...pastList].map((m) => [m.id, m.gid]))
    };
    writeFileSync(path.join(outDir, `${c.id}.json`), JSON.stringify(audit, null, 2) + "\n");
  } catch (error) {
    if (isFatalLlmError(error)) throw error;
    failed++;
    console.log(`  ${c.id}: 실패 ${String(error).slice(0, 200)}`);
  }
});
console.log(`완료. 실패 ${failed}. 위치: ${path.relative(process.cwd(), outDir)}`);
