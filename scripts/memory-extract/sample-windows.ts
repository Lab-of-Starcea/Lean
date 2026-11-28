// SSTT 스냅샷에서 골든셋 초안(draft) 구간을 뽑는다.
// 사용: pnpm sample:memory-extract [--count 40] [--seed 20261128] [--per-chat 2]
// 출력: data/golden/memory-extract/<id>.json  (labeledBy: "draft", expected 비어 있음)
// 대화방 기준과 사용자 가명은 LABELING.md 결정 8·9. app.db 시절 ericaHints는 더 이상 없다.
import { mkdirSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { snapshotPath } from "../../src/core/snapshot.ts";
import { SSTT_BOT_NAME, SSTT_SNAPSHOT, buildAliases, listSeoriChats, loadSsttChatMessages, openSstt } from "../../src/core/sstt.ts";
import { seededRandom, shuffle, splitWindows } from "../../src/modules/memory-extract/windows.ts";
import type { ChatMessage, GoldenCase } from "../../src/modules/memory-extract/types.ts";

const { values } = parseArgs({
  options: {
    count: { type: "string", default: "40" },
    seed: { type: "string", default: "20261128" },
    "per-chat": { type: "string", default: "2" },
    snapshot: { type: "string", default: SSTT_SNAPSHOT }
  }
});
const count = Number(values.count);
const perChat = Number(values["per-chat"]);
const rand = seededRandom(Number(values.seed));
const snapshot = values.snapshot!;

const db = openSstt(snapshot);
const outDir = path.join(path.dirname(snapshotPath(snapshot, "SSTT.db")), "../../golden/memory-extract");
mkdirSync(outDir, { recursive: true });
const excludedDir = path.join(path.dirname(outDir), "memory-extract-excluded");

const chatIds = listSeoriChats(db);
const aliases = buildAliases(db, chatIds);

type Pool = { chatId: string; window: ChatMessage[]; multiUser: boolean };
const pool: Pool[] = [];
for (const chatId of chatIds) {
  for (const window of splitWindows(loadSsttChatMessages(db, chatId, aliases))) {
    const speakers = new Set(window.filter((m) => m.role === "user").map((m) => m.userKey ?? m.author));
    pool.push({ chatId, window, multiUser: speakers.size > 1 });
  }
}

// 1:1 / 다인원 두 층을 번갈아 뽑고, 대화방당 perChat개로 제한한다.
const strata = new Map<string, Pool[]>();
for (const p of shuffle(pool, rand)) {
  const key = p.multiUser ? "multi" : "solo";
  strata.set(key, [...(strata.get(key) ?? []), p]);
}
const keys = [...strata.keys()].sort();
const perChatCount = new Map<string, number>();
const picked: Pool[] = [];
while (picked.length < count && keys.some((k) => strata.get(k)!.length > 0)) {
  for (const k of keys) {
    if (picked.length >= count) break;
    const list = strata.get(k)!;
    while (list.length > 0) {
      const p = list.shift()!;
      const used = perChatCount.get(p.chatId) ?? 0;
      if (used >= perChat) continue;
      perChatCount.set(p.chatId, used + 1);
      picked.push(p);
      break;
    }
  }
}

let written = 0;
for (const [i, p] of picked.entries()) {
  const id = `me-${String(i + 1).padStart(3, "0")}`;
  const file = path.join(outDir, `${id}.json`);
  // 이미 라벨링 중인 파일, 골든셋에서 뺀 파일(excluded)은 다시 쓰지 않는다.
  // 같은 seed면 앞쪽 선택이 그대로라서, --count만 늘려 뒤에 새 케이스를 덧붙일 수 있다.
  if (existsSync(file) || existsSync(path.join(excludedDir, `${id}.json`))) continue;
  const golden: GoldenCase = {
    id,
    source: { snapshot: `${snapshot}/SSTT`, chatId: p.chatId, fromMessageId: p.window[0]!.id, toMessageId: p.window.at(-1)!.id },
    input: { bot: { name: SSTT_BOT_NAME }, messages: p.window },
    expected: [],
    mustNot: [],
    labeledBy: "draft"
  };
  writeFileSync(file, JSON.stringify(golden, null, 2) + "\n");
  written++;
}

const dist = new Map<string, number>();
for (const p of picked) dist.set(p.multiUser ? "multi" : "solo", (dist.get(p.multiUser ? "multi" : "solo") ?? 0) + 1);
console.log(`후보 구간 ${pool.length}개 / 대화방 ${chatIds.length}개 → ${picked.length}개 선택, 새로 쓴 파일 ${written}개`);
console.log(`분포: ${[...dist].map(([k, v]) => `${k}=${v}`).join(", ")}, 대화방 ${perChatCount.size}개, 가명 ${aliases.size}명`);
console.log(`위치: ${outDir}`);
