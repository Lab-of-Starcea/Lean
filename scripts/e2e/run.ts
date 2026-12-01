// 끝에서 끝까지 실행: 저장소의 시점 직전 모습에서 보이는 기억을 꺼내 검색기에 준다. SPEC.md "실행".
//
//   pnpm run:e2e --store lean|erica|<저장소 실행 이름> --recall lean-v2|erica [--model claude-sonnet-5-5] [--cases dev|holdout|e2e-001,...] [--run-id ID] [--concurrency auto]
//
// 출력: data/runs/e2e/<runId>/outputs/<케이스>.json (git 제외). 이미 있는 케이스 파일은 건너뛴다.
// Erica 검색은 OpenRouter 임베딩(OPENROUTER_API_KEY)을 쓰고 Recall과 같은 캐시(data/runs/recall/embeddings.json)를 쓴다.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import type { E2ECase, E2ECaseOutput } from "../../src/e2e/types.ts";
import { ericaQuery, ericaRecall } from "../../src/modules/recall/erica-baseline.ts";
import { buildLeanRecallPrompt, parseLeanRecallOutput } from "../../src/modules/recall/lean.ts";
import { isVisible, snapshotAt, toRecallMemories } from "../../src/modules/recall/store.ts";
import type { RecallInput, RecallOutput } from "../../src/modules/recall/types.ts";
import { EMBED_DIMENSIONS, EMBED_MODEL, EmbeddingCache } from "../core/embed.ts";
import { backendMeta, concurrencyOf, isFatalLlmError } from "../core/llm.ts";
import { BOT, EMBED_CACHE, ROOT, RUNS_DIR, callClaude, loadCases, loadStore, pool, selectCases, storeRunOf } from "./common.ts";

const { values: args } = parseArgs({
  options: {
    store: { type: "string", default: "lean" },
    recall: { type: "string", default: "lean-v2" },
    model: { type: "string", default: "claude-sonnet-5-5" },
    cases: { type: "string" },
    "run-id": { type: "string" },
    concurrency: { type: "string", default: "auto" }
  }
});
const storeRun = storeRunOf(args.store!);
const recaller = args.recall!;
const isErica = recaller === "erica";
const model = isErica ? EMBED_MODEL : args.model!;
const template = isErica ? "" : readFileSync(path.join(ROOT, "src/modules/recall/prompts", `${recaller}.md`), "utf8");
const promptVersion = isErica ? "erica-embedding" : `${recaller}@${createHash("sha256").update(template).digest("hex").slice(0, 8)}`;
const short = (s: string) => (s === storeRunOf("lean") ? "lean" : s === storeRunOf("erica") ? "erica" : s);
const tag = args.cases && /^(dev|holdout)(\+(dev|holdout))?$/.test(args.cases) ? args.cases.replace("+", "-") : new Date().toISOString().slice(0, 10);
const runId = args["run-id"] ?? `store-${short(storeRun)}+recall-${recaller}__${tag}`;
const runDir = path.join(RUNS_DIR, runId);
mkdirSync(path.join(runDir, "outputs"), { recursive: true });
writeFileSync(
  path.join(runDir, "meta.json"),
  JSON.stringify({ runId, store: storeRun, recall: recaller, model, promptVersion, createdAt: new Date().toISOString(), params: isErica ? { dimensions: EMBED_DIMENSIONS, via: "openrouter" } : backendMeta(model) }, null, 2)
);

const store = loadStore(storeRun);
/** 케이스 시점에 지금 말한 사람에게 보이는 기억과 안 보이는 기억 */
function inputOf(c: E2ECase) {
  const snap = snapshotAt(store, c.point.now);
  const visible = toRecallMemories(snap.filter((m) => isVisible(m, c.point.chatId, c.point.speaker.userKey)), "r");
  const input: RecallInput = {
    bot: { name: BOT },
    now: c.point.now,
    chatId: c.point.chatId,
    speaker: c.point.speaker,
    people: c.point.people,
    messages: c.point.messages,
    memories: visible.map(({ gid: _gid, ...m }) => m)
  };
  return { input, visible };
}

const cases = selectCases(loadCases(), args.cases);
const todo = cases.filter((c) => !existsSync(path.join(runDir, "outputs", `${c.id}.json`)));
console.log(`${runId}: ${cases.length}개 중 ${todo.length}개 실행 (저장소 ${store.length}개)`);

let cache: EmbeddingCache | null = null;
if (isErica && todo.length) {
  cache = new EmbeddingCache(EMBED_CACHE);
  const n = await cache.ensure(todo.flatMap((c) => { const { input } = inputOf(c); return [ericaQuery(input), ...input.memories.map((m) => m.content)]; }));
  cache.save();
  console.log(`임베딩 새로 ${n}개`);
}

let failed = 0;
const sizes: number[] = [];
await pool(todo, isErica ? 1 : concurrencyOf(args.concurrency), async (c) => {
  const { input, visible } = inputOf(c);
  sizes.push(visible.length);
  const byId = new Map(visible.map((m) => [m.id, m]));
  const toRecalled = (o: RecallOutput) =>
    o.ids.slice(0, 5).flatMap((id) => {
      const m = byId.get(id);
      return m ? [{ id, gid: m.gid, subject: m.subject, content: m.content, visible: isVisible(m, c.point.chatId, c.point.speaker.userKey) }] : [];
    });
  let out: E2ECaseOutput;
  if (isErica) {
    const embed = (key: string) => cache!.get(key === "query" ? ericaQuery(input) : byId.get(key)!.content.slice(0, 8000))!;
    const { output } = ericaRecall(input, embed);
    out = { caseId: c.id, recalled: toRecalled(output), visibleCount: visible.length };
  } else if (!input.memories.length) {
    out = { caseId: c.id, recalled: [], visibleCount: 0 };
  } else {
    const { system, user } = buildLeanRecallPrompt(input, template);
    const started = Date.now();
    let parsed: ReturnType<typeof parseLeanRecallOutput> = { output: null, error: "not_run" };
    let raw = "", usage;
    try {
      for (let attempt = 0; attempt < 2 && !parsed.output; attempt++) {
        const r = await callClaude({ model, system, user, maxTokens: 2000 });
        raw = r.text;
        usage = r.usage;
        parsed = parseLeanRecallOutput(r.text);
      }
    } catch (error) {
      if (isFatalLlmError(error)) throw error;
      parsed = { output: null, error: String(error) };
    }
    out = { caseId: c.id, recalled: parsed.output ? toRecalled(parsed.output) : null, visibleCount: visible.length, raw, latencyMs: Date.now() - started, usage, ...(parsed.output ? {} : { error: parsed.error }) };
  }
  if (!out.recalled) failed++;
  writeFileSync(path.join(runDir, "outputs", `${c.id}.json`), JSON.stringify(out, null, 2));
});
sizes.sort((a, b) => a - b);
console.log(`완료. 실패 ${failed}개, 보이는 기억 수 중앙값 ${sizes[Math.floor(sizes.length / 2)] ?? 0}, 최대 ${sizes.at(-1) ?? 0}`);
console.log(`다음: pnpm judge:e2e ${runId}`);
