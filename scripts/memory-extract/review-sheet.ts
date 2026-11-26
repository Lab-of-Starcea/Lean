// 골든셋을 사람이 검토하기 쉬운 마크다운 한 장으로 만든다.
// 사용: pnpm review:memory-extract [--only-draft]
// 출력: data/golden/memory-extract-review.md (git 제외)
import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { loadGoldenDir } from "../../src/modules/memory-extract/golden.ts";

const { values } = parseArgs({ options: { "only-draft": { type: "boolean", default: false } } });
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../data/golden");
const cases = loadGoldenDir(path.join(root, "memory-extract")).filter(
  ({ golden }) => !values["only-draft"] || golden.labeledBy === "draft"
);

const esc = (s: string) => s.replace(/\r?\n/g, " ⏎ ").replace(/\|/g, "\\|");
const lines: string[] = [
  "# 기억 추출 골든셋 검토",
  "",
  "기준: `src/modules/memory-extract/LABELING.md`. 고칠 것은 해당 JSON 파일에서 직접 고치고, 검토가 끝나면 `labeledBy`를 `\"human\"`으로 바꾼다.",
  "",
  `총 ${cases.length}개`,
  ""
];

for (const { file, golden: g } of cases) {
  const names = new Map<string, string>();
  for (const m of g.input.messages) if (m.userKey) names.set(m.userKey, m.author);
  const who = (k: string | null) => (k === null ? "채널" : `${names.get(k) ?? "?"}`);

  lines.push(`---`, ``, `## ${g.id} · \`${file}\` · ${g.labeledBy}`, ``);
  lines.push(`대화방 \`${g.source.chatId.slice(0, 8)}\` · 메시지 ${g.input.messages.length}개 · 화자 ${names.size}명`, ``);

  lines.push(`### 초안 정답 (expected)`, ``);
  if (g.expected.length === 0) lines.push(`_(없음 — 기억할 것이 없는 구간)_`);
  for (const e of g.expected) lines.push(`- [ ] **${who(e.subjectUserKey)}** · 중요도 ${e.importanceRange.join("~")} · ${e.content}`);
  lines.push(``, `### 함정 (mustNot)`, ``);
  if (g.mustNot.length === 0) lines.push(`_(없음)_`);
  for (const s of g.mustNot) lines.push(`- [ ] ${s}`);
  if (g.notes) lines.push(``, `> 메모: ${g.notes}`);

  if (g.ericaHints && g.ericaHints.length > 0) {
    lines.push(``, `<details><summary>Erica가 뽑았던 후보 ${g.ericaHints.length}개 (참고용)</summary>`, ``);
    for (const h of g.ericaHints) lines.push(`- ${who(h.subjectUserKey)} · ${h.importance} · ${h.content}`);
    lines.push(``, `</details>`);
  }

  lines.push(``, `<details><summary>대화 원문</summary>`, ``, `| # | 시각 | 화자 | 내용 |`, `|---|---|---|---|`);
  for (const [i, m] of g.input.messages.entries()) {
    const t = m.createdAt.slice(5, 16).replace("T", " ");
    const speaker = m.role === "assistant" ? `**${m.author}**` : m.author;
    lines.push(`| ${i + 1} | ${t} | ${esc(speaker)} | ${esc(m.content)} |`);
  }
  lines.push(``, `</details>`, ``);
}

const out = path.join(root, "memory-extract-review.md");
writeFileSync(out, lines.join("\n"));
console.log(`${cases.length}개 → ${out}`);
