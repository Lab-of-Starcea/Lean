// 전체 구간 추출 결과(extract-all)로 Lean Update 골든셋 초안을 만든다. SPEC.md "케이스 만드는 법".
//
//   pnpm sample:update [--count 100] [--seed 20261128] [--per-chat 3] [--overlap 0.7] [--dev 40] [--extract-run lean-v4__claude-sonnet-5-5]
//                      [--window-size 40] [--out data/golden/update] [--prefix up] [--overlap-only] [--exclude-messages-from 폴더,...]
//
// 출력: data/golden/update/up-NNN.json (labeledBy "draft", expected 비어 있음), data/golden/update-split.json
// --out으로 다른 골든셋 폴더에 만들 수 있다(분할 파일은 "<폴더>-split.json"). --window-size가 40이 아니면
// 기본 추출 결과는 extract-all의 "<extract-run>__w<크기>" 폴더다. --overlap-only면 겹침 후보만 뽑는다.
// --exclude-messages-from 폴더[#dev|#holdout]: 그 골든셋 폴더(또는 그 분할) 케이스들의 현재 구간 메시지와 하나라도 겹치는 후보는 뺀다(개선에 쓴 케이스와 섞이지 않게).
// 이미 있는 파일은 덮어쓰지 않는다. 이미 케이스가 있으면 같은 구간을 빼고 뒤에 이어 붙이며(번호 계속),
// 새 케이스는 모두 holdout에 넣는다(dev는 고정). 후보가 모자라면 --per-chat을 올린다.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { SSTT_BOT_NAME, SSTT_SNAPSHOT } from "../../src/core/sstt.ts";
import { DEFAULT_WINDOW_OPTIONS, seededRandom, shuffle } from "../../src/modules/extract/windows.ts";
import { accumulateStore, collectPeople, hasSubjectOverlap, toIncoming, type WindowExtraction } from "../../src/modules/update/build.ts";
import type { GoldenUpdateCase } from "../../src/modules/update/types.ts";
import { EXTRACT_ALL_DIR, GOLDEN_DIR as DEFAULT_GOLDEN_DIR, ROOT, loadGoldenUpdateDir } from "./common.ts";

const { values: args } = parseArgs({
  options: {
    count: { type: "string", default: "100" },
    seed: { type: "string", default: "20261128" },
    "per-chat": { type: "string", default: "3" },
    overlap: { type: "string", default: "0.7" },
    dev: { type: "string", default: "40" },
    "extract-run": { type: "string", default: "lean-v4__claude-sonnet-5-5" },
    "window-size": { type: "string", default: String(DEFAULT_WINDOW_OPTIONS.size) },
    out: { type: "string" },
    prefix: { type: "string", default: "up" },
    "overlap-only": { type: "boolean", default: false },
    "exclude-messages-from": { type: "string" }
  }
});
const rand = seededRandom(Number(args.seed));
const windowSize = Number(args["window-size"]);
const extractRun = windowSize === DEFAULT_WINDOW_OPTIONS.size ? args["extract-run"]! : `${args["extract-run"]}__w${windowSize}`;
const runDir = path.join(EXTRACT_ALL_DIR, extractRun);
const GOLDEN_DIR = args.out ? path.resolve(ROOT, args.out) : DEFAULT_GOLDEN_DIR;
const SPLIT_FILE = `${GOLDEN_DIR}-split.json`;
type Split = { dev: string[]; holdout: string[] };
const loadSplit = () => JSON.parse(readFileSync(SPLIT_FILE, "utf8")) as Split;

const excludedMessages = new Set<string>();
for (const spec of args["exclude-messages-from"]?.split(",").filter(Boolean) ?? []) {
  // "폴더#dev"처럼 쓰면 그 폴더의 분할 파일에서 dev(또는 holdout) 케이스만 본다.
  const [dir, part] = spec.split("#") as [string, string | undefined];
  const abs = path.resolve(ROOT, dir);
  const only = part ? new Set((JSON.parse(readFileSync(`${abs}-split.json`, "utf8")) as Split)[part as keyof Split]) : null;
  for (const g of loadGoldenUpdateDir(abs)) if (!only || only.has(g.id)) for (const m of g.input.messages) excludedMessages.add(m.id);
}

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
    if (windows[k]!.messages.some((m) => excludedMessages.has(m.id))) continue;
    candidates.push({ chatId, windows: windows.slice(0, k + 1), k, overlap: hasSubjectOverlap(existing, incoming) });
  }
}

const prev = existsSync(GOLDEN_DIR) ? loadGoldenUpdateDir(GOLDEN_DIR) : [];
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
if (args["overlap-only"]) {
  take(shuffled.filter((c) => c.overlap && !picked.includes(c)), count);
} else {
  take(shuffled.filter((c) => !c.overlap), count);
  take(shuffled.filter((c) => c.overlap && !picked.includes(c)), count); // 겹침 없는 후보가 모자라면 채운다
}

mkdirSync(GOLDEN_DIR, { recursive: true });
let written = 0;
const ids: string[] = [];
for (const [i, c] of picked.entries()) {
  const id = `${args.prefix}-${String(prev.length + i + 1).padStart(3, "0")}`;
  ids.push(id);
  const file = path.join(GOLDEN_DIR, `${id}.json`);
  if (existsSync(file)) continue;
  const prior = c.windows.slice(0, -1);
  const current = c.windows.at(-1)!;
  const existing = accumulateStore(prior);
  const incoming = toIncoming(current.output);
  const golden: GoldenUpdateCase = {
    id,
    source: { snapshot: `${SSTT_SNAPSHOT}/SSTT`, chatId: c.chatId, windowIndex: current.index, extractRun },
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
if (excludedMessages.size) console.log(`제외한 메시지 ${excludedMessages.size}개와 겹치는 후보는 뺐다`);
console.log(`후보 ${candidates.length}개 (겹침 ${candidates.filter((c) => c.overlap).length}) → ${picked.length}개 선택 (겹침 ${nOverlap}), 대화방 ${used.size}개, 새로 쓴 파일 ${written}개`);
