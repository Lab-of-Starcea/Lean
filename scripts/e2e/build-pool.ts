// 골든셋 후보 시점을 뽑는다. SPEC.md "골든셋" 1.
//
//   pnpm pool:e2e [--count 220] [--seed 20261201] [--per-window 2] [--per-chat 10] [--min-history 2] [--context 12]
//
// 구간마다 사용자 메시지를 per-window개까지 무작위로 고르고, 지금 말한 사람의 히스토리 구간이 min-history개 이상이면 후보.
// 저장소를 보지 않으므로 Lean과 Erica 어느 쪽에도 치우치지 않는다. Recall 골든셋 시점은 뺀다.
// 출력: data/golden/e2e-pool/pool-NNN.json (labeledBy "draft", expected 비어 있음). 이미 있는 폴더면 멈춘다.
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { SSTT_SNAPSHOT } from "../../src/core/sstt.ts";
import { historyWindows } from "../../src/e2e/history.ts";
import type { E2ECase } from "../../src/e2e/types.ts";
import { seededRandom, shuffle } from "../../src/modules/extract/windows.ts";
import { loadCases as loadRecallCases } from "../recall/common.ts";
import { POOL_DIR, ROOT, collectPeople, historyFor, loadRawWindows, saveCase } from "./common.ts";

const { values: args } = parseArgs({
  options: {
    count: { type: "string", default: "220" },
    seed: { type: "string", default: "20261201" },
    "per-window": { type: "string", default: "2" },
    "per-chat": { type: "string", default: "10" },
    "min-history": { type: "string", default: "2" },
    context: { type: "string", default: "12" }
  }
});
if (existsSync(POOL_DIR)) throw new Error(`${POOL_DIR}가 이미 있습니다. 새로 뽑으려면 폴더를 옮기세요.`);
const windows = loadRawWindows();
const people = collectPeople(windows);
const rand = seededRandom(Number(args.seed));
const excluded = new Set(loadRecallCases(path.join(ROOT, "data/golden/recall")).map((g) => g.source.messageId));

const candidates: E2ECase[] = [];
for (const w of windows) {
  const positions = w.messages.map((m, i) => ({ m, i })).filter(({ m, i }) => m.role === "user" && m.userKey && i >= 3 && m.content.trim().length > 0 && !excluded.has(m.id));
  for (const { m: q, i } of shuffle(positions, rand).slice(0, Number(args["per-window"]))) {
    // 지금 말한 사람이 실제로 말한 히스토리 구간 수 (지금 방의 다른 사람 구간은 세지 않는다)
    const own = historyWindows(windows, { now: q.createdAt, chatId: w.chatId, speakerKey: q.userKey! }).filter((h) => h.messages.some((m) => m.userKey === q.userKey));
    if (own.length < Number(args["min-history"])) continue;
    const messages = w.messages.slice(Math.max(0, i + 1 - Number(args.context)), i + 1);
    const keys = new Set([q.userKey!, ...messages.flatMap((m) => (m.userKey ? [m.userKey] : []))]);
    candidates.push({
      id: "",
      source: { snapshot: `${SSTT_SNAPSHOT}/SSTT`, chatId: w.chatId, windowIndex: w.index, messageId: q.id },
      point: {
        now: q.createdAt,
        chatId: w.chatId,
        speaker: { userKey: q.userKey!, name: q.author },
        people: people.filter((p) => keys.has(p.userKey)).sort((a, b) => a.userKey.localeCompare(b.userKey)),
        messages
      },
      history: { windows: [], messages: 0, chars: 0 },
      expected: { required: [], allowed: [], stale: [] },
      labeledBy: "draft"
    });
  }
}

const used = new Map<string, number>();
const picked: E2ECase[] = [];
for (const c of shuffle(candidates, rand)) {
  if (picked.length >= Number(args.count)) break;
  const n = used.get(c.source.chatId) ?? 0;
  if (n >= Number(args["per-chat"])) continue;
  used.set(c.source.chatId, n + 1);
  picked.push(c);
}
mkdirSync(POOL_DIR, { recursive: true });
let truncated = 0;
const sizes: number[] = [];
picked.forEach((c, i) => {
  c.id = `pool-${String(i + 1).padStart(3, "0")}`;
  c.history = historyFor(c).info;
  if (c.history.truncatedBefore) truncated++;
  sizes.push(c.history.chars);
  saveCase(POOL_DIR, c);
});
sizes.sort((a, b) => a - b);
console.log(`Recall 골든셋 시점 ${excluded.size}개는 뺐습니다.`);
console.log(`후보 ${candidates.length}개 중 ${picked.length}개 (대화방 ${used.size}개). 히스토리 글자 수 중앙값 ${sizes[Math.floor(sizes.length / 2)] ?? 0}, 최대 ${sizes.at(-1) ?? 0}, 잘린 케이스 ${truncated}개`);
