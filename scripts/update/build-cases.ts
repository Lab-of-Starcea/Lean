// 전체 구간 추출 결과(extract-all)로 Lean Update 골든셋 초안을 만든다. SPEC.md "케이스 만드는 법".
//
//   pnpm sample:update [--count 100] [--seed 20261128] [--per-chat 3] [--overlap 0.7] [--dev 40] [--extract-run lean-v4__claude-sonnet-5-5]
//
// 출력: data/golden/update/up-NNN.json (labeledBy "draft", expected 비어 있음), data/golden/update-split.json
// 이미 있는 파일은 덮어쓰지 않는다. 이미 케이스가 있으면 같은 구간을 빼고 뒤에 이어 붙이며(번호 계속),
// 새 케이스는 모두 holdout에 넣는다(dev는 고정). 후보가 모자라면 --per-chat을 올린다.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { SSTT_BOT_NAME, SSTT_SNAPSHOT } from "../../src/core/sstt.ts";
import { seededRandom, shuffle } from "../../src/modules/extract/windows.ts";
import { accumulateStore, collectPeople, hasSubjectOverlap, toIncoming, type WindowExtraction } from "../../src/modules/update/build.ts";
import type { GoldenUpdateCase } from "../../src/modules/update/types.ts";
import { EXTRACT_ALL_DIR, GOLDEN_DIR, SPLIT_FILE, loadGoldenUpdateDir, loadSplit } from "./common.ts";

const { values: args } = parseArgs({
  options: {
    count: { type: "string", default: "100" },
    seed: { type: "string", default: "20261128" },
    "per-chat": { type: "string", default: "3" },
    overlap: { type: "string", default: "0.7" },
    dev: { type: "string", default: "40" },
    "extract-run": { type: "string", default: "lean-v4__claude-sonnet-5-5" }
  }
});
const rand = seededRandom(Number(args.seed));
const runDir = path.join(EXTRACT_ALL_DIR, args["extract-run"]!);

type Candidate = { chatId: string; windows: WindowExtraction[]; k: number; overlap: boolean };
const candidates: Candidate[] = [];
for (const chatId of readdirSync(runDir).sort()) {
  const windows: WindowExtraction[] = readdirSync(path.join(runDir, chatId))
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => JSON.parse(readFileSync(path.join(runDir, chatId, f), "utf8")) as WindowExtraction);
  for (let k = 1; k < windows.length; k++) {
    const existing = accumulateStore(windows.slice(0, k));
    const incoming = toIncoming(windows[k]!.output);
    if (existing.length === 0 || incoming.length === 0) continue;
    candidates.push({ chatId, windows: windows.slice(0, k + 1), k, overlap: hasSubjectOverlap(existing, incoming) });
  }
}

const prev = existsSync(GOLDEN_DIR) ? loadGoldenUpdateDir() : [];
const keyOf = (chatId: string, windowIndex: number) => `${chatId}#${windowIndex}`;
const taken = new Set(prev.map((g) => keyOf(g.source.chatId, g.source.windowIndex)));
const count = Number(args.count) - prev.length;
const perChat = Number(args["per-chat"]);
const wantOverlap = Math.max(0, Math.round(Number(args.count) * Number(args.overlap)) - prev.length);
const used = new Map<string, number>();
for (const g of prev) used.set(g.source.chatId, (used.get(g.source.chatId) ?? 0) + 1);
const picked: Candidate[] = [];
const take = (list: Candidate[], limit: number) => {
  for (const c of list) {
    if (picked.length >= limit) break;
    if ((used.get(c.chatId) ?? 0) >= perChat) continue;
    used.set(c.chatId, (used.get(c.chatId) ?? 0) + 1);
    picked.push(c);
  }
};
const shuffled = shuffle(candidates, rand).filter((c) => !taken.has(keyOf(c.chatId, c.windows[c.k]!.index)));
take(shuffled.filter((c) => c.overlap), wantOverlap);
take(shuffled.filter((c) => !c.overlap), count);
take(shuffled.filter((c) => c.overlap && !picked.includes(c)), count); // 겹침 없는 후보가 모자라면 채운다

mkdirSync(GOLDEN_DIR, { recursive: true });
let written = 0;
const ids: string[] = [];
for (const [i, c] of picked.entries()) {
  const id = `up-${String(prev.length + i + 1).padStart(3, "0")}`;
  ids.push(id);
  const file = path.join(GOLDEN_DIR, `${id}.json`);
  if (existsSync(file)) continue;
  const prior = c.windows.slice(0, -1);
  const current = c.windows.at(-1)!;
  const existing = accumulateStore(prior);
  const incoming = toIncoming(current.output);
  const golden: GoldenUpdateCase = {
    id,
    source: { snapshot: `${SSTT_SNAPSHOT}/SSTT`, chatId: c.chatId, windowIndex: current.index, extractRun: args["extract-run"]! },
    input: {
      bot: { name: SSTT_BOT_NAME },
      now: current.messages.at(-1)!.createdAt,
      people: collectPeople(c.windows, existing, incoming),
      existing,
      incoming,
      messages: current.messages
    },
    expected: [],
    labeledBy: "draft"
  };
  writeFileSync(file, JSON.stringify(golden, null, 2) + "\n");
  written++;
}

if (existsSync(SPLIT_FILE)) {
  const split = loadSplit();
  const known = new Set([...split.dev, ...split.holdout]);
  const added = ids.filter((id) => !known.has(id));
  if (added.length) {
    split.holdout = [...split.holdout, ...added].sort();
    writeFileSync(SPLIT_FILE, JSON.stringify(split, null, 2) + "\n");
    console.log(`분할: holdout에 ${added.length}개 추가 (dev ${split.dev.length}, holdout ${split.holdout.length})`);
  }
} else {
  const order = shuffle(ids, seededRandom(Number(args.seed) + 1));
  const dev = order.slice(0, Number(args.dev)).sort();
  const holdout = order.slice(Number(args.dev)).sort();
  writeFileSync(SPLIT_FILE, JSON.stringify({ dev, holdout }, null, 2) + "\n");
  console.log(`분할: dev ${dev.length}, holdout ${holdout.length} → ${SPLIT_FILE}`);
}
const nOverlap = picked.filter((c) => c.overlap).length;
console.log(`후보 ${candidates.length}개 (겹침 ${candidates.filter((c) => c.overlap).length}) → ${picked.length}개 선택 (겹침 ${nOverlap}), 대화방 ${used.size}개, 새로 쓴 파일 ${written}개`);
