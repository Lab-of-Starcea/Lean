// 서리 대화방 전체 구간을 시간 순으로 따라가며 기억 저장소를 만든다. SPEC.md "케이스 만드는 법" 1.
// 추출은 Lean Update가 만든 extract-all(lean-v4), 갱신은 Lean Update lean-v7 프롬프트.
//
//   pnpm store:recall [--update-prompt lean-v7] [--model claude-sonnet-5-5] [--concurrency auto] [--extract-run lean-v4__claude-sonnet-5-5]
//   pnpm store:recall --update-prompt erica --extract-run erica-compact__claude-sonnet-5-5
//     Erica 전체 흐름 재현 (끝에서 끝까지 평가, src/e2e/SPEC.md): Erica 추출 결과에 Erica 지문 갱신. LLM을 부르지 않고,
//     같은 주인의 기억 전체와 비교한다(Lean Update처럼 60개로 자르지 않는다).
//
// 출력: data/runs/recall/store/<extractRun>__<prompt>/store.json, done.json, decisions/<chatId>/<구간>.json (git 제외)
// 같은 주인을 건드리는 구간끼리만 시간 순으로 하나씩 처리하고, 나머지는 동시에 돈다. 중간에 멈춰도 이어서 돈다.
// Lean Update 응답이 두 번 실패하면 그 구간은 Erica 지문 방식으로 처리하고 decisions에 fallback으로 남긴다.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { SSTT_BOT_NAME } from "../../src/core/sstt.ts";
import { applyWindow, prepareWindow, windowEnd, windowKeys, type StoreMemory } from "../../src/modules/recall/store.ts";
import { ericaUpdate } from "../../src/modules/update/erica-baseline.ts";
import { buildLeanUpdatePrompt, parseLeanUpdateOutput } from "../../src/modules/update/lean.ts";
import type { UpdateDecision } from "../../src/modules/update/types.ts";
import { isFatalLlmError, llmBackend, concurrencyOf } from "../core/llm.ts";
import { ROOT, STORE_DIR, callClaude, collectNames, loadWindows } from "./common.ts";

const { values: args } = parseArgs({
  options: {
    "update-prompt": { type: "string", default: "lean-v7" },
    model: { type: "string", default: "claude-sonnet-5-5" },
    concurrency: { type: "string", default: "auto" },
    "extract-run": { type: "string", default: "lean-v4__claude-sonnet-5-5" }
  }
});
const isErica = args["update-prompt"] === "erica";
const template = isErica ? "" : readFileSync(path.join(ROOT, "src/modules/update/prompts", `${args["update-prompt"]}.md`), "utf8");
const outDir = path.join(STORE_DIR, `${args["extract-run"]}__${args["update-prompt"]}`);
const storeFile = path.join(outDir, "store.json");
const doneFile = path.join(outDir, "done.json");
mkdirSync(outDir, { recursive: true });

const windows = loadWindows(args["extract-run"]!).sort((a, b) => windowEnd(a).localeCompare(windowEnd(b)) || a.chatId.localeCompare(b.chatId) || a.index - b.index);
const people = collectNames(windows);
const store: StoreMemory[] = existsSync(storeFile) ? JSON.parse(readFileSync(storeFile, "utf8")) : [];
const done = new Set<string>(existsSync(doneFile) ? JSON.parse(readFileSync(doneFile, "utf8")) : []);
const keyOf = (w: { chatId: string; index: number }) => `${w.chatId}#${w.index}`;
const todo = windows.filter((w) => !done.has(keyOf(w)) && windowKeys(w).length > 0);
console.log(`구간 ${windows.length}개 (기억 있는 구간 ${windows.filter((w) => windowKeys(w).length).length}), 남은 것 ${todo.length}개, 저장소 ${store.length}개`);

let saving = Promise.resolve();
const persist = () => {
  saving = saving.then(() => {
    writeFileSync(storeFile, JSON.stringify(store));
    writeFileSync(doneFile, JSON.stringify([...done]));
  });
  return saving;
};

async function decide(w: (typeof todo)[number]) {
  if (isErica) {
    const prep = prepareWindow(store, w, people, SSTT_BOT_NAME, Infinity);
    return { prep, decisions: ericaUpdate(prep.input).decisions, raw: "", fallback: false };
  }
  const prep = prepareWindow(store, w, people, SSTT_BOT_NAME);
  const { system, user } = buildLeanUpdatePrompt(prep.input, template);
  let decisions: UpdateDecision[] | null = null;
  let raw = "";
  for (let attempt = 0; attempt < 2 && !decisions; attempt++) {
    try {
      const r = await callClaude({ model: args.model!, system, user, maxTokens: 4000 });
      raw = r.text;
      decisions = parseLeanUpdateOutput(r.text).output?.decisions ?? null;
    } catch (error) {
      if (isFatalLlmError(error)) throw error;
      raw = String(error);
    }
  }
  const fallback = !decisions;
  // 빠진 새 기억은 add로 채운다. 없는 대상은 apply.ts가 무시한다.
  const byIncoming = new Map((decisions ?? ericaUpdate(prep.input).decisions).map((d) => [d.incoming, d]));
  const final = prep.input.incoming.map((n) => byIncoming.get(n.id) ?? { incoming: n.id, action: "add" as const, targets: [] });
  return { prep, decisions: final, raw, fallback };
}

// 같은 열쇠(주인)를 가진 앞 구간이 끝나야 시작한다. 동시에 도는 수는 concurrency로 묶는다.
const last = new Map<string, Promise<void>>();
let running = 0;
const waiters: Array<() => void> = [];
const acquire = async () => {
  if (running >= concurrencyOf(args.concurrency)) await new Promise<void>((r) => waiters.push(r));
  running++;
};
const release = () => {
  running--;
  waiters.shift()?.();
};
let finished = 0, fallbacks = 0;
const jobs = todo.map((w) => {
  const keys = windowKeys(w);
  const before = keys.map((k) => last.get(k)).filter(Boolean) as Promise<void>[];
  const job = (async () => {
    await Promise.all(before);
    await acquire();
    try {
      const { prep, decisions, raw, fallback } = await decide(w);
      applyWindow(store, w, prep, decisions);
      done.add(keyOf(w));
      const file = path.join(outDir, "decisions", w.chatId, `${String(w.index).padStart(3, "0")}.json`);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify({ chatId: w.chatId, index: w.index, at: windowEnd(w), fallback, backend: isErica ? "erica-fingerprint" : llmBackend(), localToGid: Object.fromEntries(prep.localToGid), decisions, raw }, null, 2));
      if (fallback) fallbacks++;
      await persist();
      if (++finished % 10 === 0) console.log(`  ${finished}/${todo.length} (저장소 ${store.length}개, fallback ${fallbacks})`);
    } finally {
      release();
    }
  })();
  for (const k of keys) last.set(k, job);
  return job;
});
await Promise.all(jobs);
await persist();
const active = store.filter((m) => m.history.at(-1)!.status === "active").length;
console.log(`완료. 저장소 ${store.length}개 (active ${active}), fallback ${fallbacks}개. 위치: ${path.relative(ROOT, outDir)}`);
