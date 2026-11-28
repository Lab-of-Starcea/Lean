// 자동 개선 루프용 골든셋 분할: dev(프롬프트를 고칠 때 보는 쪽) / holdout(마지막에 한 번만 재는 쪽).
// 사용: pnpm split:memory-extract
// 2026-11-28 결정: 지금 검토가 끝난 케이스(36개)를 dev로 고정한다. 그 뒤에 추가로 뽑아 검토하는 케이스는 모두 holdout이다.
// 출력: data/golden/memory-extract-split.json  { createdAt, dev: [...] } (이미 있으면 덮어쓰지 않는다)
//   --cases에 넘길 목록:  pnpm split:memory-extract --print dev | holdout
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { loadGoldenDir } from "../../src/modules/memory-extract/golden.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const { values } = parseArgs({ options: { print: { type: "string" } } });
const out = path.join(ROOT, "data/golden/memory-extract-split.json");
const cases = loadGoldenDir(path.join(ROOT, "data/golden/memory-extract")).map((x) => x.golden);

if (!existsSync(out)) {
  const dev = cases.filter((g) => g.labeledBy === "human").map((g) => g.id).sort();
  writeFileSync(out, JSON.stringify({ createdAt: new Date().toISOString(), dev }, null, 2) + "\n");
  console.error(`dev ${dev.length}개로 고정 → ${path.relative(ROOT, out)}`);
}
const devSet = new Set((JSON.parse(readFileSync(out, "utf8")) as { dev: string[] }).dev);
const dev = cases.filter((g) => devSet.has(g.id)).map((g) => g.id);
// holdout은 사람이 검토를 마친 것만 (초안은 확정 점수에 못 쓴다)
const holdout = cases.filter((g) => !devSet.has(g.id) && g.labeledBy === "human").map((g) => g.id);
const pending = cases.filter((g) => !devSet.has(g.id) && g.labeledBy !== "human").length;

if (values.print === "dev") console.log(dev.join(","));
else if (values.print === "holdout") console.log(holdout.join(","));
else console.log(`dev ${dev.length}개 / holdout ${holdout.length}개 (검토 대기 ${pending}개)`);
