// 라벨러 A가 단 후보(pool)에서 골든셋을 고른다. SPEC.md "골든셋" 3.
//
//   pnpm select:e2e [--count 100] [--empty 30] [--stale-max 35] [--dev 40] [--seed 20261201]
//
// 필수 있는 시점 중 옛 사실이 있는 시점(정보가 바뀐 사람)을 stale-max개까지 먼저 넣고, 나머지는 무작위로 채운다.
// data/golden/e2e/e2e-NNN.json으로 옮기고 dev/holdout을 대화방 단위로 나눈다. 골든셋 폴더가 이미 있으면 멈춘다.
//
//   E2E_POOL_DIR=data/golden/e2e-pool-2 pnpm select:e2e --into holdout --count 40 --empty 10
//     holdout 늘리기: 두 번째 후보에서 골라 기존 번호 뒤에 이어 붙이고 모두 holdout에 넣는다 (dev 대화방은 후보에서 이미 빠졌다)
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { seededRandom, shuffle } from "../../src/modules/extract/windows.ts";
import { GOLDEN_DIR, POOL_DIR, SPLIT_FILE, loadCases, loadSplit, saveCase } from "./common.ts";

const { values: args } = parseArgs({
  options: {
    count: { type: "string", default: "100" },
    empty: { type: "string", default: "30" },
    "stale-max": { type: "string", default: "35" },
    dev: { type: "string", default: "40" },
    seed: { type: "string", default: "20261201" },
    into: { type: "string" }
  }
});
const into = args.into;
if (into && into !== "holdout") throw new Error("--into holdout");
if (!into && existsSync(GOLDEN_DIR)) throw new Error(`${GOLDEN_DIR}가 이미 있습니다.`);
const rand = seededRandom(Number(args.seed));
const labeled = shuffle(loadCases(POOL_DIR).filter((c) => c.labels?.a), rand);
const count = Number(args.count);
const wantEmpty = Number(args.empty);
const req = (c: (typeof labeled)[number]) => c.labels!.a!.expected.required.length > 0;
const withStale = labeled.filter((c) => req(c) && c.labels!.a!.expected.stale.length > 0);
const plain = labeled.filter((c) => req(c) && c.labels!.a!.expected.stale.length === 0);
const empty = labeled.filter((c) => !req(c));
const emptyPick = empty.slice(0, wantEmpty);
const first = withStale.slice(0, Number(args["stale-max"]));
const rest = shuffle([...withStale.slice(first.length), ...plain], rand);
const nonEmptyPick = [...first, ...rest].slice(0, count - emptyPick.length);
const picked = [...nonEmptyPick, ...emptyPick];
if (picked.length < count) console.log(`후보가 모자랍니다: 필수 있음 ${withStale.length + plain.length} (옛 사실 ${withStale.length}), 빈 시점 ${empty.length}`);

if (into) {
  const split = loadSplit();
  const devChats = new Set(loadCases().filter((c) => split.dev.includes(c.id)).map((c) => c.source.chatId));
  const start = loadCases().reduce((m, c) => Math.max(m, Number(c.id.slice(4))), 0);
  const ids: string[] = [];
  [...picked]
    .filter((c) => !devChats.has(c.source.chatId))
    .sort((a, b) => a.id.localeCompare(b.id))
    .forEach((c, i) => {
      const id = `e2e-${String(start + i + 1).padStart(3, "0")}`;
      ids.push(id);
      saveCase(GOLDEN_DIR, { ...c, id, notes: `후보 ${c.id} (holdout 늘리기)` });
    });
  writeFileSync(SPLIT_FILE, JSON.stringify({ ...split, holdout: [...split.holdout, ...ids] }, null, 2) + "\n");
  console.log(`holdout에 ${ids.length}개 더함 (${ids[0]}~${ids.at(-1)}). 필수 있음 ${picked.filter(req).length}, 빈 시점 ${picked.filter((c) => !req(c)).length}`);
  process.exit(0);
}

// 대화방 단위로 dev를 채운다.
const byChat = new Map<string, typeof picked>();
for (const c of picked) byChat.set(c.source.chatId, [...(byChat.get(c.source.chatId) ?? []), c]);
const devChats = new Set<string>();
let devCount = 0;
for (const chat of shuffle([...byChat.keys()].sort(), seededRandom(Number(args.seed) + 1))) {
  if (devCount >= Number(args.dev)) break;
  if (devCount + byChat.get(chat)!.length > Number(args.dev) + 3) continue; // 큰 방 하나로 dev가 넘치지 않게
  devChats.add(chat);
  devCount += byChat.get(chat)!.length;
}
mkdirSync(GOLDEN_DIR, { recursive: true });
const dev: string[] = [], holdout: string[] = [];
[...picked]
  .sort((a, b) => a.id.localeCompare(b.id))
  .forEach((c, i) => {
    const id = `e2e-${String(i + 1).padStart(3, "0")}`;
    (devChats.has(c.source.chatId) ? dev : holdout).push(id);
    saveCase(GOLDEN_DIR, { ...c, id, notes: `후보 ${c.id}` });
  });
writeFileSync(SPLIT_FILE, JSON.stringify({ dev, holdout }, null, 2) + "\n");
const stale = nonEmptyPick.filter((c) => c.labels!.a!.expected.stale.length).length;
console.log(`골든셋 ${picked.length}개 (필수 있음 ${nonEmptyPick.length}, 그중 옛 사실 ${stale}, 빈 시점 ${emptyPick.length}), dev ${dev.length} (대화방 ${devChats.size}), holdout ${holdout.length}`);
