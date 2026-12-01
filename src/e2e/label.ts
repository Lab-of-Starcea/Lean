// 끝에서 끝까지 평가의 모델 프롬프트와 응답 파싱: 라벨러 A, B, 판정, 꺼낸 기억 판정, 단계별 원인, Mythos 검토.
// 기준 문서(LABELING.md) 전문을 시스템 프롬프트에 넣는다.
import { extractJson, formatKst } from "../modules/extract/lean-v1.ts";
import type { MemorySubject } from "../modules/extract/types.ts";
import { subjectLabel } from "../modules/update/lean.ts";
import { formatRecent } from "./history.ts";
import { VERDICTS, type E2ECase, type E2EExpected, type Fact, type PolicyCall, type StaleFact, type Verdict } from "./types.ts";

const oneLine = (s: string) => s.replace(/\r?\n/g, " ⏎ ");
export const namesOf = (c: E2ECase) => new Map(c.point.people.map((p) => [p.userKey, p.name]));

/** 모든 프롬프트가 함께 쓰는 시점 설명: 히스토리 + 최근 대화 */
export function formatPoint(c: E2ECase, historyText: string, bot: string) {
  return [
    `나: ${bot}`,
    `지금: ${formatKst(c.point.now)}`,
    `지금 대화방: ${c.point.chatId.slice(-6)}`,
    `지금 말한 사람: ${c.point.speaker.name}`,
    `## 히스토리 (이 시점 전에 끝난 구간 ${c.history.windows.length}개${c.history.truncatedBefore ? `, 길어서 ${formatKst(c.history.truncatedBefore)} 이전은 뺐다` : ""})\n\n${historyText}`,
    `## 최근 대화 (${c.point.messages.length}개, 마지막이 지금 메시지)\n\n${formatRecent(c.point.messages, bot, namesOf(c))}`
  ].join("\n\n");
}

export function formatExpected(e: E2EExpected) {
  const line = (f: Fact) => `${f.id}: ${f.text}`;
  return [
    `필수 사실:\n${e.required.map(line).join("\n") || "(없음)"}`,
    `허용 사실:\n${e.allowed.map(line).join("\n") || "(없음)"}`,
    `옛 사실 (이 시점엔 이미 바뀜):\n${e.stale.map((s) => `${s.id}: ${s.text} (지금은: ${s.current})`).join("\n") || "(없음)"}`
  ].join("\n\n");
}

const FACTS_OUTPUT = `## 출력

JSON만 낸다.
{"required": [{"fact": "사실 한 문장", "evidence": ["히스토리 메시지 id"], "why": "왜 필수인지 한 문장"}],
 "allowed": [{"fact": "...", "evidence": ["..."]}],
 "stale": [{"fact": "이 시점엔 이미 바뀐 옛 내용", "current": "지금 맞는 내용", "evidence": ["옛 내용 근거 id", "바뀐 근거 id"]}],
 "notes": "애매했던 점 한두 문장. 없으면 빈 문자열"}
없으면 빈 배열.`;

export function labelerSystem(kind: "a" | "b", labeling: string) {
  const how =
    kind === "a"
      ? `## 판단 순서

1. 지금 메시지와 최근 대화가 무엇에 관한 것인지 한 줄로 정리한다.
2. 히스토리에서 지금 말한 사람, 이 방, 서리 자신에 대한 사실 가운데 지금 대화와 이어지는 것을 찾는다.
3. 각각 필수, 허용, 무관을 정하고, 그 사이에 바뀐 사실이 있으면 옛 사실로 적는다.
4. 필수가 정말 "모르면 답이 틀리거나 어색해지는" 사실인지 다시 확인한다.`
      : `## 판단 순서

1. 서리가 지금 메시지에 할 법한 좋은 답을 머릿속으로 한두 문장 떠올린다.
2. 그 답을 쓰려면 히스토리에서 꼭 알아야 하는 사실을 찾는다. 그것이 필수다.
3. 그 밖에 답을 조금 더 자연스럽게 해 줄 사실을 허용으로 단다.
4. 그 사실들이 히스토리 안에서 나중에 바뀌었는지 끝까지 확인하고, 바뀐 옛 내용은 옛 사실로 적는다.`;
  return `너는 서리의 기억 평가 골든셋 정답을 다는 라벨러다. 아래 라벨링 기준을 그대로 따른다.

${labeling}

${how}

${FACTS_OUTPUT}`;
}

export function judgeSystem(labeling: string) {
  return `너는 서리의 기억 평가 골든셋의 판정자다. 두 라벨러(A, B)가 같은 시점에 따로 사실 목록을 냈다. 아래 라벨링 기준과 히스토리로 따져 최종 목록을 만든다.
- 둘 다 필수로 적은 사실(표현이 달라도 뜻이 같으면 같은 사실)은 필수로 둔다.
- 한쪽만 필수로 적은 사실은 히스토리를 보고 정한다. 확신이 없으면 허용으로 둔다.
- 같은 뜻의 사실은 하나로 합친다. 기준에 없는 새 규칙을 만들지 않는다.
- agreed는 두 라벨러의 필수 사실이 (표현 차이를 빼고) 같았으면 true.

${labeling}

${FACTS_OUTPUT.replace('"notes": "애매했던 점 한두 문장. 없으면 빈 문자열"}', '"agreed": true, "notes": "무엇을 왜 택했는지 한두 문장"}')}`;
}

export function reviewSystem(labeling: string) {
  return `너는 서리의 기억 평가 골든셋의 최종 검토자다. 사람 검토자 대신 정답 사실 목록을 확정한다.
히스토리와 최근 대화를 직접 읽고, 지금 정답이 라벨링 기준에 맞는지 본다. 맞으면 그대로 두고, 틀리면 고친다.
requiredChanged는 필수 사실을 더하거나 빼거나 뜻을 바꿨으면 true다 (표현만 다듬은 것은 false).

${labeling}

${FACTS_OUTPUT.replace('"notes": "애매했던 점 한두 문장. 없으면 빈 문자열"}', '"requiredChanged": false, "notes": "무엇을 왜 고쳤는지, 또는 그대로 둔 이유 한두 문장"}')}`;
}

type RawFact = { fact?: unknown; text?: unknown; evidence?: unknown; why?: unknown; current?: unknown };

function toFacts(raw: unknown, prefix: string, validIds?: Set<string>): Fact[] {
  if (!Array.isArray(raw)) return [];
  return (raw as RawFact[])
    .map((r) => ({ text: String(r?.fact ?? r?.text ?? "").trim(), evidence: Array.isArray(r?.evidence) ? r.evidence.map(String) : [], why: r?.why ? String(r.why) : undefined, current: r?.current }))
    .filter((r) => r.text)
    .map((r, i) => ({
      id: `${prefix}${i + 1}`,
      text: r.text,
      evidence: validIds ? r.evidence.filter((e) => validIds.has(e)) : r.evidence,
      ...(r.why ? { why: r.why } : {}),
      ...(prefix === "s" ? { current: String(r.current ?? "").trim() } : {})
    }));
}

export type FactsParse = { expected: E2EExpected; notes: string; agreed?: boolean; requiredChanged?: boolean } | null;

/** 사실 목록 응답 파싱. id는 f, a, s 번호로 새로 매긴다 */
export function parseFacts(text: string, validIds?: Set<string>): FactsParse {
  const p = extractJson(text) as Record<string, unknown> | undefined;
  if (!p || typeof p !== "object" || !Array.isArray(p.required)) return null;
  return {
    expected: { required: toFacts(p.required, "f", validIds), allowed: toFacts(p.allowed, "a", validIds), stale: toFacts(p.stale, "s", validIds) as StaleFact[] },
    notes: String(p.notes ?? ""),
    ...(typeof p.agreed === "boolean" ? { agreed: p.agreed } : {}),
    ...(typeof p.requiredChanged === "boolean" ? { requiredChanged: p.requiredChanged } : {})
  };
}

/** 판정에 주는 라벨러 답 (id에 라벨러 이름을 붙인다) */
export function formatLabel(name: string, e: E2EExpected, notes?: string) {
  const req = e.required.map((f) => `${name}-${f.id}: ${f.text}${f.why ? ` (이유: ${f.why})` : ""}`).join("\n") || "(없음)";
  const allowed = e.allowed.map((f) => `${name}-${f.id}: ${f.text}`).join("\n") || "(없음)";
  const stale = e.stale.map((s) => `${name}-${s.id}: ${s.text} (지금은: ${s.current})`).join("\n") || "(없음)";
  return `## 라벨러 ${name}\n필수:\n${req}\n허용:\n${allowed}\n옛 사실:\n${stale}\n메모: ${notes || "-"}`;
}

// ---- 꺼낸 기억 판정 (judge:e2e) ----

export function verdictSystem(labeling: string) {
  return `너는 서리의 기억 평가 채점자다. 어떤 기억 시스템이 이 시점에 꺼내 온 기억들을 하나씩, 정답 사실과 히스토리에 비춰 가른다.
어느 시스템이 꺼냈는지는 모른다. 기억마다 독립적으로 판단한다. 아래 기준의 "꺼낸 기억 판정 기준"을 그대로 따른다.

${labeling}

## 출력

JSON만 낸다. 받은 기억 id 모두에 대해 하나씩.
{"verdicts": [{"id": "m1", "verdict": "required" | "allowed" | "stale" | "false" | "irrelevant", "facts": ["담은 정답 사실 id (f, a, s 번호)"], "why": "한 문장"}]}`;
}

export function formatMemories(items: Array<{ id: string; subject: MemorySubject; content: string }>, names: Map<string, string>) {
  return items.map((m) => `${m.id} | ${subjectLabel(m.subject, names)} | ${oneLine(m.content)}`).join("\n") || "(없음)";
}

export type VerdictParse = Map<string, { verdict: Verdict; facts: string[]; why: string }>;

export function parseVerdicts(text: string, ids: Set<string>): VerdictParse | null {
  const p = extractJson(text) as { verdicts?: unknown } | undefined;
  if (!p || !Array.isArray(p.verdicts)) return null;
  const out: VerdictParse = new Map();
  for (const v of p.verdicts as Array<Record<string, unknown>>) {
    const id = String(v?.id ?? "");
    const verdict = String(v?.verdict ?? "") as Verdict;
    if (!ids.has(id) || !VERDICTS.includes(verdict)) continue;
    out.set(id, { verdict, facts: Array.isArray(v.facts) ? v.facts.map(String) : [], why: String(v.why ?? "") });
  }
  return out.size === ids.size ? out : null;
}

export function verdictReviewSystem(labeling: string) {
  return `너는 서리의 기억 평가 채점의 최종 검토자다. 채점 모델이 아래 기억들을 "stale"(옛 정보)이나 "false"(사실과 다름)로 판정했다. 이 판정은 가장 무거운 오류로 세므로, 히스토리를 직접 읽고 맞는지 확인한다.
판정이 맞으면 그대로, 틀리면 바른 판정으로 고친다. 기준은 아래 "꺼낸 기억 판정 기준".

${labeling}

## 출력

JSON만 낸다. 받은 기억 id 모두에 대해 하나씩.
{"verdicts": [{"id": "m1", "verdict": "required" | "allowed" | "stale" | "false" | "irrelevant", "facts": ["담은 정답 사실 id"], "why": "한 문장"}]}`;
}

// ---- 단계별 원인 (attribute:e2e) ----

export const ATTRIBUTE_SYSTEM = `너는 기억 저장소 감사자다. 정답 사실 목록과 어떤 기억 저장소의 기억 목록을 받는다.
사실마다 그 사실(같은 뜻)을 담은 기억 id를 모두 찾는다. 표현이 달라도 뜻이 같으면 담은 것이다. 일부만 담았으면 서리가 그 사실을 아는 데 충분할 때만 넣는다.
- 지금 기억(v번호): 이 시점에 살아 있는 기억
- 지난 기억(h번호): 이 시점 전에 저장됐지만 지금은 지워졌거나 다른 기억으로 바뀐 기억

## 출력

JSON만 낸다. 받은 사실 id 모두에 대해 하나씩.
{"facts": [{"id": "f1", "now": ["v3"], "past": ["h2"]}]}`;

export type AttributeParse = Map<string, { now: string[]; past: string[] }>;

export function parseAttribution(text: string, factIds: Set<string>): AttributeParse | null {
  const p = extractJson(text) as { facts?: unknown } | undefined;
  if (!p || !Array.isArray(p.facts)) return null;
  const out: AttributeParse = new Map();
  for (const f of p.facts as Array<Record<string, unknown>>) {
    const id = String(f?.id ?? "");
    if (!factIds.has(id)) continue;
    out.set(id, { now: Array.isArray(f.now) ? f.now.map(String) : [], past: Array.isArray(f.past) ? f.past.map(String) : [] });
  }
  return out.size === factIds.size ? out : null;
}

// ---- Extract 결정으로 본 저장 대상 여부 (policy:e2e) ----

export function policySystem(extractLabeling: string) {
  return `너는 Lean Extract(기억 추출) 기준의 심판이다. 아래는 사용자가 확정한 "무엇을 기억할지" 기준 전문이다.
평가 골든셋의 정답 사실마다, 이 기준을 따르는 기억 추출기가 그 사실을 저장해야 하는지 정한다.
- store: 기준상 저장 대상이다
- excluded: 기준의 결정이 저장하지 말라고 하거나 다른 모듈 몫이라고 한다. 결정 번호를 decision에 적는다 (예: "15")
- borderline: 기준만으로는 갈린다
사실의 근거 메시지는 히스토리에서 직접 확인한다. 기준에 없는 새 규칙을 만들지 않는다.

# Lean Extract 라벨링 기준

${extractLabeling}

## 출력

JSON만 낸다. 받은 사실 id 모두에 대해 하나씩.
{"facts": [{"id": "f1", "verdict": "store" | "excluded" | "borderline", "decision": "15", "why": "한 문장"}]}`;
}

export function parsePolicy(text: string, ids: Set<string>): Map<string, PolicyCall> | null {
  const p = extractJson(text) as { facts?: unknown } | undefined;
  if (!p || !Array.isArray(p.facts)) return null;
  const out = new Map<string, PolicyCall>();
  for (const f of p.facts as Array<Record<string, unknown>>) {
    const id = String(f?.id ?? "");
    const verdict = String(f?.verdict ?? "");
    if (!ids.has(id) || (verdict !== "store" && verdict !== "excluded" && verdict !== "borderline")) continue;
    out.set(id, { verdict, ...(f.decision ? { decision: String(f.decision) } : {}), why: String(f.why ?? "") });
  }
  return out.size === ids.size ? out : null;
}
