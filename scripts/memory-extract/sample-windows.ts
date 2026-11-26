// 스냅샷에서 골든셋 초안(draft) 구간을 뽑는다.
// 사용: pnpm sample:memory-extract [--count 40] [--seed 20261126] [--per-chat 2]
// 출력: data/golden/memory-extract/<id>.json  (labeledBy: "draft", expected 비어 있음)
import { mkdirSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { DEFAULT_SNAPSHOT, loadChatMessages, openSnapshot, snapshotPath } from "../../src/core/snapshot.ts";
import { seededRandom, shuffle, splitWindows } from "../../src/modules/memory-extract/windows.ts";
import type { ChatMessage, GoldenCase } from "../../src/modules/memory-extract/types.ts";

const { values } = parseArgs({
  options: {
    count: { type: "string", default: "40" },
    seed: { type: "string", default: "20261126" },
    "per-chat": { type: "string", default: "2" },
    snapshot: { type: "string", default: DEFAULT_SNAPSHOT }
  }
});
const count = Number(values.count);
const perChat = Number(values["per-chat"]);
const rand = seededRandom(Number(values.seed));
const snapshot = values.snapshot!;

const db = openSnapshot(snapshot);
const outDir = path.join(path.dirname(snapshotPath(snapshot)), "../../golden/memory-extract");
mkdirSync(outDir, { recursive: true });

type Chat = { id: string; botName: string };
const chats = db
  .prepare(
    `select m.chat_id id, b.name botName from messages m join bots b on b.id = m.bot_id
     group by m.chat_id having count(*) >= 15`
  )
  .all() as unknown as Chat[];

type HintRow = { content: string; importance: number; subject_user_key: string | null; status: string; created_at: number };
const hintStmt = db.prepare(
  `select content, importance, subject_user_key, status, created_at from memory_candidates
   where chat_id = ? and created_at between ? and ? order by created_at`
);

type Pool = { chat: Chat; window: ChatMessage[]; multiUser: boolean; hints: HintRow[] };
const pool: Pool[] = [];
for (const chat of chats) {
  for (const window of splitWindows(loadChatMessages(db, chat.id))) {
    const start = Date.parse(window[0]!.createdAt) / 1000;
    const end = Date.parse(window.at(-1)!.createdAt) / 1000;
    const speakers = new Set(window.filter((m) => m.role === "user").map((m) => m.userKey ?? m.author));
    // 압축은 구간이 끝난 뒤 돌기 때문에 후보 생성 시각이 조금 늦다. 6시간 여유를 둔다.
    const hints = hintStmt.all(chat.id, start, end + 6 * 3600) as unknown as HintRow[];
    pool.push({ chat, window, multiUser: speakers.size > 1, hints });
  }
}

// 4개 층(1:1/다인원 × Erica 후보 유무)을 번갈아 뽑고, 대화방당 perChat개로 제한한다.
const strata = new Map<string, Pool[]>();
for (const p of shuffle(pool, rand)) {
  const key = `${p.multiUser ? "multi" : "solo"}-${p.hints.length > 0 ? "hint" : "nohint"}`;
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
      const used = perChatCount.get(p.chat.id) ?? 0;
      if (used >= perChat) continue;
      perChatCount.set(p.chat.id, used + 1);
      picked.push(p);
      break;
    }
  }
}

let written = 0;
for (const [i, p] of picked.entries()) {
  const id = `me-${String(i + 1).padStart(3, "0")}`;
  const file = path.join(outDir, `${id}.json`);
  if (existsSync(file)) continue; // 이미 라벨링 중인 파일은 덮어쓰지 않는다
  const golden: GoldenCase = {
    id,
    source: { snapshot, chatId: p.chat.id, fromMessageId: p.window[0]!.id, toMessageId: p.window.at(-1)!.id },
    input: { bot: { name: p.chat.botName }, messages: p.window },
    expected: [],
    mustNot: [],
    labeledBy: "draft",
    ericaHints: p.hints.map((h) => ({
      content: h.content,
      importance: h.importance,
      subjectUserKey: h.subject_user_key,
      status: h.status
    }))
  };
  writeFileSync(file, JSON.stringify(golden, null, 2) + "\n");
  written++;
}

const dist = new Map<string, number>();
for (const p of picked) {
  const k = `${p.multiUser ? "multi" : "solo"}-${p.hints.length > 0 ? "hint" : "nohint"}`;
  dist.set(k, (dist.get(k) ?? 0) + 1);
}
console.log(`후보 구간 ${pool.length}개 / 대화방 ${chats.length}개 → ${picked.length}개 선택, 새로 쓴 파일 ${written}개`);
console.log(`분포: ${[...dist].map(([k, v]) => `${k}=${v}`).join(", ")}, 대화방 ${perChatCount.size}개`);
console.log(`위치: ${outDir}`);
