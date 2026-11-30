// 골든셋 후보 시점(pool)을 뽑는다. SPEC.md "케이스 만드는 법" 2.
//
//   pnpm pool:recall [--count 200] [--seed 20261130] [--per-window 3] [--per-chat 10] [--min-visible 3] [--context 12] [--store-run lean-v4__claude-sonnet-5-5__lean-v7] [--exclude-golden]
//   --exclude-golden: 지금 골든셋(data/golden/recall)에 있는 시점 메시지는 뽑지 않는다 (holdout2용, 다른 seed와 RECALL_POOL_DIR을 함께 쓴다)
//
// 구간마다 사용자 메시지를 per-window개까지 무작위로 고르고, 그 직전의 저장소에서 지금 말한 사람에게 보이는 기억이 min-visible개 이상이면 후보로 둔다.
// 출력: data/golden/recall-pool/pool-NNN.json (labeledBy "draft", expected 비어 있음). 이미 있는 폴더면 멈춘다.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { SSTT_BOT_NAME, SSTT_SNAPSHOT } from "../../src/core/sstt.ts";
import { seededRandom, shuffle } from "../../src/modules/extract/windows.ts";
import { isVisible, snapshotAt, toRecallMemories, type StoreMemory } from "../../src/modules/recall/store.ts";
import type { GoldenRecallCase } from "../../src/modules/recall/types.ts";
import { MAIN_GOLDEN_DIR, POOL_DIR, STORE_DIR, collectNames, loadCases, loadWindows } from "./common.ts";

const { values: args } = parseArgs({
  options: {
    count: { type: "string", default: "200" },
    seed: { type: "string", default: "20261130" },
    "per-window": { type: "string", default: "3" },
    "per-chat": { type: "string", default: "10" },
    "min-visible": { type: "string", default: "3" },
    context: { type: "string", default: "12" },
    "store-run": { type: "string", default: "lean-v4__claude-sonnet-5-5__lean-v7" },
    "exclude-golden": { type: "boolean", default: false }
  }
});
if (existsSync(POOL_DIR)) throw new Error(`${POOL_DIR}가 이미 있습니다. 새로 뽑으려면 폴더를 옮기세요.`);
const storeRun = args["store-run"]!;
const extractRun = storeRun.split("__").slice(0, 2).join("__");
const store = JSON.parse(readFileSync(path.join(STORE_DIR, storeRun, "store.json"), "utf8")) as StoreMemory[];
const windows = loadWindows(extractRun);
const people = collectNames(windows);
const rand = seededRandom(Number(args.seed));
const excluded = new Set(args["exclude-golden"] ? loadCases(MAIN_GOLDEN_DIR).map((g) => g.source.messageId) : []);

type Candidate = GoldenRecallCase;
const candidates: Candidate[] = [];
for (const w of windows) {
  const positions = w.messages.map((m, i) => ({ m, i })).filter(({ m, i }) => m.role === "user" && m.userKey && i >= 3 && m.content.trim().length > 0 && !excluded.has(m.id));
  for (const { m: q, i } of shuffle(positions, rand).slice(0, Number(args["per-window"]))) {
    const snap = snapshotAt(store, q.createdAt);
    const visible = snap.filter((m) => isVisible(m, w.chatId, q.userKey!));
    if (visible.length < Number(args["min-visible"])) continue;
    const messages = w.messages.slice(Math.max(0, i + 1 - Number(args.context)), i + 1);
    const present = new Set(w.messages.map((m) => m.userKey).filter(Boolean));
    const hiddenRaw = snap.filter((m) => !isVisible(m, w.chatId, q.userKey!) && m.subject.kind === "user" && present.has(m.subject.userKey));
    const memories = toRecallMemories(visible, "r");
    const hidden = toRecallMemories(hiddenRaw, "x").slice(-40);
    const keys = new Set([q.userKey!, ...messages.flatMap((m) => (m.userKey ? [m.userKey] : [])), ...[...memories, ...hidden].flatMap((m) => (m.subject.kind === "user" ? [m.subject.userKey] : []))]);
    candidates.push({
      id: "",
      source: { snapshot: `${SSTT_SNAPSHOT}/SSTT`, chatId: w.chatId, windowIndex: w.index, messageId: q.id, storeRun },
      input: {
        bot: { name: SSTT_BOT_NAME },
        now: q.createdAt,
        chatId: w.chatId,
        speaker: { userKey: q.userKey!, name: q.author },
        people: people.filter((p) => keys.has(p.userKey)).sort((a, b) => a.userKey.localeCompare(b.userKey)),
        messages,
        memories: memories.map(({ gid: _gid, ...m }) => m)
      },
      hidden: hidden.map(({ gid: _gid, ...m }) => m),
      expected: { required: [], allowed: [] },
      labeledBy: "draft"
    });
  }
}

const used = new Map<string, number>();
const picked: Candidate[] = [];
for (const c of shuffle(candidates, rand)) {
  if (picked.length >= Number(args.count)) break;
  const n = used.get(c.source.chatId) ?? 0;
  if (n >= Number(args["per-chat"])) continue;
  used.set(c.source.chatId, n + 1);
  picked.push(c);
}
mkdirSync(POOL_DIR, { recursive: true });
picked.forEach((c, i) => {
  c.id = `pool-${String(i + 1).padStart(3, "0")}`;
  writeFileSync(path.join(POOL_DIR, `${c.id}.json`), JSON.stringify(c, null, 2) + "\n");
});
const sizes = picked.map((c) => c.input.memories.length).sort((a, b) => a - b);
if (excluded.size) console.log(`지금 골든셋 시점 ${excluded.size}개는 뺐습니다.`);
console.log(`후보 ${candidates.length}개 중 ${picked.length}개 (대화방 ${used.size}개). 보이는 기억 수 중앙값 ${sizes[Math.floor(sizes.length / 2)] ?? 0}, 최대 ${sizes.at(-1) ?? 0}`);
