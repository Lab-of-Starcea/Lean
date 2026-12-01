// Lean View (System 2): SSTT 대화를 보는 로컬 웹 앱. 실제 대화가 들어 있으니 localhost에서만 연다.
// 사용: pnpm view  →  http://localhost:4174
//      SSTT_DB=/path/to/SSTT.db pnpm view   (다른 스냅샷을 볼 때)
// DB는 읽기 전용으로 연다. 화면은 기본으로 가명과 가린 글을 보이고, "원래대로" 스위치를 켜면 ?raw=1로 원래 값을 받는다.
import { createServer, type ServerResponse } from "node:http";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { openSstt } from "../../src/core/sstt.ts";
import { CHAT_GROUPS, buildViewIndex, loadChatTurns, presentChats, searchTurns } from "../../src/core/sstt-view.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT ?? 4174);
const page = path.join(here, "view.html");
// 공통 스타일은 System 1의 <style>을 그대로 넣어 모양을 맞춘다 (Lean Update 화면과 같은 방식).
const basePage = path.resolve(here, "../extract/review-app.html");
function renderPage() {
  const style = readFileSync(basePage, "utf8").match(/<style>([\s\S]*?)<\/style>/)?.[1] ?? "";
  return readFileSync(page, "utf8").replace("/*BASE_STYLE*/", () => style);
}
const brandDir = path.resolve(here, "../../assets/brand");
const fontDir = path.resolve(here, "../../assets/fonts");
const BRAND_TYPES: Record<string, string> = { ".png": "image/png", ".svg": "image/svg+xml" };

const dbFile = process.env.SSTT_DB ? path.resolve(process.env.SSTT_DB) : null;
if (dbFile && !existsSync(dbFile)) {
  console.error(`SSTT_DB 파일이 없음: ${dbFile}`);
  process.exit(1);
}
let db: DatabaseSync;
try {
  db = dbFile ? new DatabaseSync(dbFile, { readOnly: true }) : openSstt();
} catch (e) {
  console.error(`SSTT.db를 열 수 없음 (data/raw/<날짜>/SSTT.db 또는 SSTT_DB): ${(e as Error).message}`);
  process.exit(1);
}
const started = Date.now();
const index = buildViewIndex(db);
console.log(`대화방 ${index.totals.chats}개, 턴 ${index.totals.turns}개 (${Date.now() - started}ms)`);

function findFont(): string | null {
  if (!existsSync(fontDir)) return null;
  const f = readdirSync(fontDir).find((n) => /\.(woff2|woff|ttf|otf)$/i.test(n));
  return f ? path.join(fontDir, f) : null;
}

function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

createServer((req, res) => {
  try {
    const url = new URL(req.url ?? "/", `http://localhost:${PORT}`);
    const raw = url.searchParams.get("raw") === "1";
    if (req.method !== "GET") return send(res, 405, { error: "읽기 전용" });
    if (url.pathname === "/") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      return res.end(renderPage());
    }
    if (url.pathname === "/assets/fonts/brand") {
      const file = findFont();
      if (!file) return send(res, 404, { error: "글꼴 없음" });
      res.writeHead(200, { "content-type": "font/woff2", "cache-control": "max-age=3600" });
      return res.end(readFileSync(file));
    }
    const brand = url.pathname.match(/^\/assets\/brand\/([\w.-]+)$/);
    if (brand) {
      const file = path.join(brandDir, brand[1]!);
      const type = BRAND_TYPES[path.extname(file)];
      if (!type || !existsSync(file)) return send(res, 404, { error: "없음" });
      res.writeHead(200, { "content-type": type, "cache-control": "max-age=3600" });
      return res.end(readFileSync(file));
    }
    if (url.pathname === "/api/chats") {
      return send(res, 200, { groups: CHAT_GROUPS, totals: index.totals, chats: presentChats(index, { raw }) });
    }
    const chat = url.pathname.match(/^\/api\/chats\/([\w-]+)$/);
    if (chat) {
      const turns = loadChatTurns(db, index, chat[1]!, { raw });
      return turns ? send(res, 200, { turns }) : send(res, 404, { error: "대화방 없음" });
    }
    if (url.pathname === "/api/search") {
      const limit = 300;
      const hits = searchTurns(db, index, url.searchParams.get("q") ?? "", { raw }, limit + 1);
      return send(res, 200, { hits: hits.slice(0, limit), more: hits.length > limit });
    }
    send(res, 404, { error: "없음" });
  } catch (e) {
    send(res, 500, { error: (e as Error).message });
  }
}).listen(PORT, "127.0.0.1", () => {
  console.log(`Lean View: http://localhost:${PORT}`);
  if (!findFont()) console.log("글꼴 파일 없음, 시스템 글꼴로 표시 (assets/fonts/README.md)");
});
