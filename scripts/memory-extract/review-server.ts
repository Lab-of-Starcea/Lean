// 골든셋 검토용 로컬 웹 앱. 실제 대화가 들어 있으니 localhost에서만 연다.
// 사용: pnpm review-app:memory-extract  →  http://localhost:4173
//      GOLDEN_DIR=/path/to/data/golden/memory-extract pnpm review-app:memory-extract
import { createServer } from "node:http";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadGoldenDir, validateGoldenCase } from "../../src/modules/memory-extract/golden.ts";
import type { GoldenCase } from "../../src/modules/memory-extract/types.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
// 다른 체크아웃(worktree 등)에서 띄울 때는 GOLDEN_DIR로 골든셋 폴더를 직접 가리킬 수 있다.
const dir = path.resolve(process.env.GOLDEN_DIR ?? path.join(here, "../../data/golden/memory-extract"));
const page = path.join(here, "review-app.html");
const labeling = path.resolve(here, "../../src/modules/memory-extract/LABELING.md");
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
