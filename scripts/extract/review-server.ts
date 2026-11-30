// 골든셋 검토용 로컬 웹 앱. 실제 대화가 들어 있으니 localhost에서만 연다.
// 사용: pnpm review-app:extract  →  http://localhost:4173  (Lean Update 골든셋은 /update)
//      GOLDEN_DIR=/path/to/data/golden/extract pnpm review-app:extract
import { createServer } from "node:http";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadGoldenDir, validateGoldenCase } from "../../src/modules/extract/golden.ts";
import type { GoldenCase } from "../../src/modules/extract/types.ts";
import { formatErrors as updateFormatErrors } from "../../src/modules/update/score.ts";
import { UPDATE_ACTIONS, type GoldenUpdateCase } from "../../src/modules/update/types.ts";
import { expectedErrors as recallExpectedErrors } from "../../src/modules/recall/score.ts";
import type { GoldenRecallCase, RecallExpected } from "../../src/modules/recall/types.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
// 다른 체크아웃(worktree 등)에서 띄울 때는 GOLDEN_DIR로 골든셋 폴더를 직접 가리킬 수 있다.
const dir = path.resolve(process.env.GOLDEN_DIR ?? path.join(here, "../../data/golden/extract"));
const page = path.join(here, "review-app.html");
// Lean Update 화면 (System 1의 두 번째 탭). 스타일은 Extract 화면의 <style>을 그대로 넣어 모양을 맞춘다.
const updateDir = path.resolve(process.env.UPDATE_GOLDEN_DIR ?? path.join(here, "../../data/golden/update"));
const updateSplit = path.join(path.dirname(updateDir), "update-split.json");
const updatePage = path.resolve(here, "../update/review-update.html");
const updateLabeling = path.resolve(here, "../../src/modules/update/LABELING.md");
function renderUpdatePage() {
  const style = readFileSync(page, "utf8").match(/<style>([\s\S]*?)<\/style>/)?.[1] ?? "";
  return readFileSync(updatePage, "utf8").replace("/*EXTRACT_STYLE*/", () => style);
}
function loadUpdateCases(): GoldenUpdateCase[] {
  if (!existsSync(updateDir)) return [];
  return readdirSync(updateDir).filter((f) => f.endsWith(".json")).sort()
    .map((f) => JSON.parse(readFileSync(path.join(updateDir, f), "utf8")) as GoldenUpdateCase);
}
// Lean Recall 화면 (System 1의 세 번째 탭). 사람은 검토 대상(recall-review.json)만 본다 (LABELING.md "라벨 만드는 법" 5).
const recallDir = path.resolve(process.env.RECALL_GOLDEN_DIR ?? path.join(here, "../../data/golden/recall"));
const recallSplit = path.join(path.dirname(recallDir), "recall-split.json");
// RECALL_REVIEW_SPLIT=holdout2면 recall-review-holdout2.json을 보여 준다 (scripts/recall/review-queue.ts --split)
const recallReviewSplit = process.env.RECALL_REVIEW_SPLIT ?? "holdout";
const recallQueue = path.resolve(process.env.RECALL_REVIEW_FILE ?? path.join(path.dirname(recallDir), recallReviewSplit === "holdout" ? "recall-review.json" : `recall-review-${recallReviewSplit}.json`));
const recallPage = path.resolve(here, "../recall/review-recall.html");
const recallLabeling = path.resolve(here, "../../src/modules/recall/LABELING.md");
function loadRecallCases(): GoldenRecallCase[] {
  if (!existsSync(recallDir)) return [];
  return readdirSync(recallDir).filter((f) => f.endsWith(".json")).sort()
    .map((f) => JSON.parse(readFileSync(path.join(recallDir, f), "utf8")) as GoldenRecallCase);
}
const sameExpected = (a: RecallExpected, b: RecallExpected) => {
  const norm = (e: RecallExpected) => JSON.stringify({ r: e.required.map((g) => [...g].sort()).sort(), a: [...e.allowed].sort() });
  return norm(a) === norm(b);
};

const labeling = path.resolve(here, "../../src/modules/extract/LABELING.md");
const brandDir = path.resolve(here, "../../assets/brand");
const BRAND_TYPES: Record<string, string> = { ".png": "image/png", ".svg": "image/svg+xml" };
// seori.info와 같은 글꼴(온글잎 콘콘체). 파일은 assets/fonts/ 에 있다 (배포 허락: assets/fonts/README.md).
// 파일이 없으면 화면은 시스템 글꼴로 보인다.
const fontDir = path.resolve(here, "../../assets/fonts");
const FONT_TYPES: Record<string, string> = { ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf", ".otf": "font/otf" };
function findBrandFont(): string | null {
  if (!existsSync(fontDir)) return null;
  const files = readdirSync(fontDir).filter((f) => FONT_TYPES[path.extname(f).toLowerCase()]).sort();
  const pick = files.find((f) => /corncorn|konkon|콘콘/i.test(f)) ?? files[0];
  return pick ? path.join(fontDir, pick) : null;
}
const PORT = Number(process.env.PORT ?? 4173);

function send(res: import("node:http").ServerResponse, status: number, body: unknown, type = "application/json") {
  res.writeHead(status, { "content-type": `${type}; charset=utf-8`, "cache-control": "no-store" });
  res.end(type === "application/json" ? JSON.stringify(body) : String(body));
}

async function readBody(req: import("node:http").IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
}

createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", `http://localhost:${PORT}`);
    if (req.method === "GET" && url.pathname === "/") {
      return send(res, 200, readFileSync(page, "utf8"), "text/html");
    }
    if (req.method === "GET" && url.pathname === "/assets/fonts/brand") {
      const file = findBrandFont();
      if (!file) return send(res, 404, { error: "assets/fonts/ 에 글꼴 파일이 없음" });
      res.writeHead(200, { "content-type": FONT_TYPES[path.extname(file).toLowerCase()]!, "cache-control": "max-age=3600" });
      return res.end(readFileSync(file));
    }
    const brand = url.pathname.match(/^\/assets\/brand\/([\w.-]+)$/);
    if (req.method === "GET" && brand) {
      const type = BRAND_TYPES[path.extname(brand[1]!)];
      const file = path.join(brandDir, brand[1]!);
      if (!type || !existsSync(file)) return send(res, 404, { error: "not found" });
      res.writeHead(200, { "content-type": type, "cache-control": "max-age=3600" });
      return res.end(readFileSync(file));
    }
    if (req.method === "GET" && url.pathname === "/update") {
      return send(res, 200, renderUpdatePage(), "text/html");
    }
    if (req.method === "GET" && url.pathname === "/api/update/labeling") {
      return send(res, 200, readFileSync(updateLabeling, "utf8"), "text/markdown");
    }
    if (req.method === "GET" && url.pathname === "/api/update/cases") {
      if (!existsSync(updateDir)) return send(res, 500, { error: `골든셋 폴더가 없음: ${updateDir}` });
      const split = existsSync(updateSplit) ? JSON.parse(readFileSync(updateSplit, "utf8")) : { dev: [], holdout: [] };
      return send(res, 200, { cases: loadUpdateCases(), split });
    }
    const um = url.pathname.match(/^\/api\/update\/cases\/(up-\d{3})$/);
    if (req.method === "PUT" && um) {
      const file = path.join(updateDir, `${um[1]}.json`);
      if (!existsSync(file)) return send(res, 404, { error: `${um[1]} 파일이 없어요` });
      const current = JSON.parse(readFileSync(file, "utf8")) as GoldenUpdateCase;
      const patch = (await readBody(req)) as Pick<GoldenUpdateCase, "expected" | "notes" | "labeledBy">;
      // 라벨 필드만 바꾼다. input/source는 서버가 원본을 유지한다.
      const expected = (patch.expected ?? []).map((e) => ({
        incoming: String(e.incoming),
        action: e.action,
        targets: e.action === "add" || e.action === "skip" ? [] : (e.targets ?? []).map(String),
        ...(e.action === "revise" && e.content?.trim() ? { content: e.content.trim() } : {}),
        ...(e.alsoAccept?.length ? { alsoAccept: e.alsoAccept } : {})
      }));
      const next: GoldenUpdateCase = { ...current, expected, notes: patch.notes?.trim() || undefined, labeledBy: patch.labeledBy === "human" ? "human" : "draft" };
      const errors = updateFormatErrors(next, { decisions: expected });
      for (const e of expected) if (!(UPDATE_ACTIONS as readonly string[]).includes(e.action)) errors.push(`${e.incoming}: 잘못된 결정`);
      if (errors.length > 0) return send(res, 422, { errors });
      writeFileSync(file, JSON.stringify(next, null, 2) + "\n");
      return send(res, 200, { ok: true, golden: next });
    }
    if (req.method === "GET" && url.pathname === "/recall") {
      const style = readFileSync(page, "utf8").match(/<style>([\s\S]*?)<\/style>/)?.[1] ?? "";
      return send(res, 200, readFileSync(recallPage, "utf8").replace("/*EXTRACT_STYLE*/", () => style), "text/html");
    }
    if (req.method === "GET" && url.pathname === "/api/recall/labeling") {
      return send(res, 200, readFileSync(recallLabeling, "utf8"), "text/markdown");
    }
    if (req.method === "GET" && url.pathname === "/api/recall/cases") {
      if (!existsSync(recallDir)) return send(res, 500, { error: `골든셋 폴더가 없음: ${recallDir}` });
      const split = existsSync(recallSplit) ? JSON.parse(readFileSync(recallSplit, "utf8")) : { dev: [], holdout: [] };
      const queue = existsSync(recallQueue) ? JSON.parse(readFileSync(recallQueue, "utf8")) : { items: [] };
      return send(res, 200, { cases: loadRecallCases(), split, queue });
    }
    const rm = url.pathname.match(/^\/api\/recall\/cases\/(rc-\d{3})$/);
    if (req.method === "PUT" && rm) {
      const file = path.join(recallDir, `${rm[1]}.json`);
      if (!existsSync(file)) return send(res, 404, { error: `${rm[1]} 파일이 없어요` });
      const current = JSON.parse(readFileSync(file, "utf8")) as GoldenRecallCase;
      const patch = (await readBody(req)) as { expected: RecallExpected; notes?: string };
      const expected: RecallExpected = {
        required: (patch.expected?.required ?? []).map((g) => g.map(String)).filter((g) => g.length),
        allowed: (patch.expected?.allowed ?? []).map(String)
      };
      const errors = recallExpectedErrors(current, expected);
      if (errors.length) return send(res, 422, { errors });
      // 처음 검토할 때의 모델 라벨을 남겨 두고, 사람이 바꿨는지 기록한다 (무작위 검사의 합의 라벨 정확도).
      const before = current.labels?.review?.before ?? current.expected;
      const next: GoldenRecallCase = {
        ...current,
        expected,
        notes: patch.notes?.trim() || undefined,
        labeledBy: "human",
        labels: { ...current.labels, review: { before, changed: !sameExpected(before, expected), reviewedAt: new Date().toISOString() } }
      };
      writeFileSync(file, JSON.stringify(next, null, 2) + "\n");
      return send(res, 200, { ok: true, golden: next });
    }
    if (req.method === "GET" && url.pathname === "/api/labeling") {
      return send(res, 200, readFileSync(labeling, "utf8"), "text/markdown");
    }
    if (req.method === "GET" && url.pathname === "/api/cases") {
      if (!existsSync(dir)) {
        return send(res, 500, { error: `골든셋 폴더가 없음: ${dir} (data 폴더나 심볼릭 링크 위치를 확인)` });
      }
      return send(res, 200, loadGoldenDir(dir).map(({ file, golden }) => ({ file, golden })));
    }
    const m = url.pathname.match(/^\/api\/cases\/(me-\d{3})$/);
    if (req.method === "PUT" && m) {
      const file = path.join(dir, `${m[1]}.json`);
      // 화면을 연 뒤에 골든셋에서 뺀(excluded로 옮긴) 케이스면 저장하지 않고 알려 준다.
      if (!existsSync(file)) return send(res, 410, { error: `${m[1]}은 골든셋에서 빠진 케이스라 저장하지 않았어요. 목록을 새로 불러왔어요.`, gone: true });
      const current = JSON.parse(readFileSync(file, "utf8")) as GoldenCase;
      const patch = (await readBody(req)) as Pick<GoldenCase, "expected" | "mustNot" | "notes" | "labeledBy">;
      // 라벨 필드만 바꾼다. input/source/ericaHints는 서버가 원본을 유지한다.
      const next: GoldenCase = {
        ...current,
        expected: patch.expected,
        mustNot: patch.mustNot,
        notes: patch.notes,
        labeledBy: patch.labeledBy
      };
      const errors = validateGoldenCase(next);
      if (errors.length > 0) return send(res, 422, { errors });
      writeFileSync(file, JSON.stringify(next, null, 2) + "\n");
      return send(res, 200, { ok: true, golden: next });
    }
    send(res, 404, { error: "not found" });
  } catch (err) {
    console.error(`[${req.method} ${req.url}]`, err);
    send(res, 500, { error: String(err) });
  }
}).listen(PORT, "127.0.0.1", () => {
  console.log(`골든셋 검토: http://localhost:${PORT}`);
  console.log(existsSync(dir) ? `골든셋 폴더: ${dir}` : `⚠ 골든셋 폴더가 없음: ${dir}`);
  const font = findBrandFont();
  console.log(font ? `글꼴: ${path.basename(font)}` : `글꼴 파일 없음 → 시스템 글꼴로 표시 (assets/fonts/README.md 참고)`);
});
