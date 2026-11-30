// 두 라벨러의 답을 비교하고 합친다. LABELING.md "라벨 만드는 법" 2~3.
import { extractJson } from "../extract/lean-v1.ts";
import type { RecallExpected } from "./types.ts";

export type LabelParse = { expected: RecallExpected; notes: string; reasons: Record<string, string> } | null;

/**
 * 라벨러 출력: {"required": [{"ids": ["r3"], "why": "..."}], "allowed": ["r5"], "notes": "..."}
 * required는 ["r3"] 같은 배열이나 "r3" 문자열도 받는다.
 */
export function parseLabel(text: string, visibleIds: Set<string>): LabelParse {
  const parsed = extractJson(text) as { required?: unknown; allowed?: unknown; notes?: unknown } | undefined;
  if (!parsed || !Array.isArray(parsed.required) || !Array.isArray(parsed.allowed)) return null;
  const reasons: Record<string, string> = {};
  const seen = new Set<string>();
  const keep = (id: unknown) => {
    const s = String(id).trim();
    if (!visibleIds.has(s) || seen.has(s)) return null;
    seen.add(s);
    return s;
  };
  const required: string[][] = [];
  for (const item of parsed.required as unknown[]) {
    const ids = typeof item === "string" ? [item] : Array.isArray(item) ? item : (item as { ids?: unknown })?.ids;
    const group = (Array.isArray(ids) ? ids : [ids]).map(keep).filter((x): x is string => !!x);
    if (!group.length) continue;
    const why = typeof item === "object" && item && "why" in item ? String((item as { why: unknown }).why) : "";
    if (why) reasons[group.join("/")] = why;
    required.push(group);
  }
  const allowed = (parsed.allowed as unknown[]).map(keep).filter((x): x is string => !!x);
  return { expected: { required, allowed }, notes: typeof parsed.notes === "string" ? parsed.notes.trim() : "", reasons };
}

const flat = (e: RecallExpected) => new Set(e.required.flat());
const anyOk = (e: RecallExpected) => new Set([...e.required.flat(), ...e.allowed]);

/** 한쪽이 필수로 단 기억을 다른 쪽이 무관으로 둔 id들. 비어 있으면 합의 */
export function disagreements(a: RecallExpected, b: RecallExpected): string[] {
  const okA = anyOk(a), okB = anyOk(b);
  return [...[...flat(a)].filter((id) => !okB.has(id)), ...[...flat(b)].filter((id) => !okA.has(id))].sort();
}

/** 합의한 두 답을 합친다. 둘 다 필수인 기억만 필수(묶음은 두 답의 묶음을 이어 붙인다), 나머지는 허용 */
export function mergeAgreed(a: RecallExpected, b: RecallExpected): RecallExpected {
  const fa = flat(a), fb = flat(b);
  const both = new Set([...fa].filter((id) => fb.has(id)));
  const parent = new Map<string, string>();
  const find = (x: string): string => (parent.get(x) === x ? x : (parent.set(x, find(parent.get(x)!)), parent.get(x)!));
  for (const id of both) parent.set(id, id);
  for (const grp of [...a.required, ...b.required]) {
    const ids = grp.filter((id) => both.has(id));
    for (const id of ids.slice(1)) parent.set(find(id), find(ids[0]!));
  }
  const groups = new Map<string, string[]>();
  for (const id of both) groups.set(find(id), [...(groups.get(find(id)) ?? []), id]);
  const sortIds = (xs: string[]) => [...xs].sort((x, y) => Number(x.slice(1)) - Number(y.slice(1)));
  const required = [...groups.values()].map(sortIds).sort((x, y) => Number(x[0]!.slice(1)) - Number(y[0]!.slice(1)));
  const allowed = sortIds([...new Set([...fa, ...fb, ...a.allowed, ...b.allowed])].filter((id) => !both.has(id)));
  return { required, allowed };
}
