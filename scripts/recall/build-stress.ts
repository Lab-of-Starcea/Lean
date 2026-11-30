// 큰 저장소 시험을 만든다. SPEC.md "큰 저장소 시험" (2026-11-30 사용자 결정).
//
//   pnpm stress:recall [--min 60] [--max 150] [--seed 20261130]
//
// 지금 골든셋(data/golden/recall)의 케이스마다, 보이는 기억에 다른 사람들의 실제 기억을 섞어 min~max개로 늘린다.
// 섞는 기억은 지금 말한 사람의 기억처럼 보이게 주인을 바꾸고, 문장 속 원래 주인의 가명을 지금 말한 사람의 가명으로 바꾼다.
// 원래 기억과 섞은 기억을 처음 저장된 순서로 다시 번호 매기고, 정답의 id도 따라 바꾼다.
// 섞은 기억은 라벨이 없으므로 두 라벨러와 판정을 다시 돌린다 (RECALL_SET=stress pnpm label:recall --stage a, b, judge).
// 출력: data/golden/recall-stress/<같은 id>.json (분할은 지금 골든셋과 같다). 이미 있는 파일은 건너뛴다.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { seededRandom, shuffle } from "../../src/modules/extract/windows.ts";
import type { StoreMemory } from "../../src/modules/recall/store.ts";
import type { GoldenRecallCase, RecallMemory } from "../../src/modules/recall/types.ts";
import { MAIN_GOLDEN_DIR, STORE_DIR, collectNames, loadCases, loadWindows } from "./common.ts";

const { values: args } = parseArgs({
  options: { min: { type: "string", default: "60" }, max: { type: "string", default: "150" }, seed: { type: "string", default: "20261130" } }
});
const outDir = path.join(path.dirname(MAIN_GOLDEN_DIR), "recall-stress");
mkdirSync(outDir, { recursive: true });
const rand = seededRandom(Number(args.seed));
const storeCache = new Map<string, StoreMemory[]>();
const namesCache = new Map<string, Map<string, string>>();
let written = 0;

for (const g of loadCases(MAIN_GOLDEN_DIR)) {
  const file = path.join(outDir, `${g.id}.json`);
  if (existsSync(file)) continue;
  const run = g.source.storeRun;
  if (!storeCache.has(run)) {
    storeCache.set(run, JSON.parse(readFileSync(path.join(STORE_DIR, run, "store.json"), "utf8")));
    namesCache.set(run, new Map(collectNames(loadWindows(run.split("__").slice(0, 2).join("__"))).map((p) => [p.userKey, p.name])));
  }
  const store = storeCache.get(run)!;
  const names = namesCache.get(run)!;
  const speaker = g.input.speaker;
  const own = new Set(g.input.memories.map((m) => m.content));
  // 섞을 후보: 다른 사람의 개인 기억 (마지막 상태가 active인 것). 대화방, 서리 기억은 섞지 않는다.
  const pool = store.filter((m) => m.subject.kind === "user" && m.subject.userKey !== speaker.userKey && m.history.at(-1)!.status === "active" && !own.has(m.content));
  const target = Math.floor(Number(args.min) + rand() * (Number(args.max) - Number(args.min) + 1));
  const need = Math.max(0, Math.min(pool.length, target - g.input.memories.length));
  const picked = shuffle(pool, rand).slice(0, need);
  const distractors: Array<RecallMemory & { distractor: true }> = picked.map((m) => {
    const s = m.history.at(-1)!;
    const ownerName = m.subject.kind === "user" ? names.get(m.subject.userKey) : undefined;
    return {
      id: "",
      subject: { kind: "user", userKey: speaker.userKey },
      chatId: g.input.chatId,
      content: ownerName ? m.content.replaceAll(ownerName, speaker.name) : m.content,
      category: m.category,
      importance: s.importance,
      occurrenceCount: s.occurrenceCount,
      // 시점보다 늦게 저장된 기억이면 시점 직전으로 당긴다 (미래 날짜가 보이지 않게)
      createdAt: m.createdAt < g.input.now ? m.createdAt : g.input.now,
      updatedAt: s.updatedAt < g.input.now ? s.updatedAt : g.input.now,
      distractor: true
    };
  });
  const all = [...g.input.memories.map((m) => ({ ...m, distractor: false })), ...distractors]
    .map((m, order) => ({ m, order }))
    .sort((a, b) => a.m.createdAt.localeCompare(b.m.createdAt) || a.order - b.order)
    .map((x) => x.m);
  const remap = new Map<string, string>();
  const memories = all.map((m, i) => {
    const id = `r${i + 1}`;
    if (!m.distractor) remap.set(m.id, id);
    const { distractor: _d, ...rest } = m;
    return { ...rest, id };
  });
  const distractorIds = all.flatMap((m, i) => (m.distractor ? [`r${i + 1}`] : []));
  const mapIds = (ids: string[]) => ids.map((id) => remap.get(id)!);
  const next: GoldenRecallCase & { stress: { base: string; distractors: string[] } } = {
    ...g,
    input: { ...g.input, memories },
    expected: { required: g.expected.required.map(mapIds), allowed: mapIds(g.expected.allowed) },
    labels: undefined,
    labeledBy: "draft",
    notes: undefined,
    stress: { base: g.id, distractors: distractorIds }
  };
  writeFileSync(file, JSON.stringify(next, null, 2) + "\n");
  written++;
}
console.log(`큰 저장소 시험 ${written}개를 새로 썼습니다 → ${outDir}. 다음: RECALL_SET=stress pnpm label:recall --stage a`);
