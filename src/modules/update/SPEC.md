# Lean Update — 기억 갱신 (모듈 1b)

> Lean Extract가 대화 구간에서 새로 뽑은 기억을, 이미 저장된 기억 목록과 비교해서
> **새 기억마다 무엇을 할지** 정한다. 추출(1a)과 요약(1c)은 이 모듈의 책임이 아니다.

## 왜 따로 재나

Erica는 갱신을 판단하는 단계가 없었다 (`Erica src/lib/engine/compact.ts`의 `approveCandidate`, `memory/reconcile.ts`).
- 새 후보의 제목과 내용을 정규화한 문자열(`memoryFingerprint`)이 기존 기억과 **글자까지 같을 때만** "반복 강화"했다.
- 같은 주인의 기존 기억과 임베딩 유사도가 0.94 이상이면 사람 검토(`needs_review`)로 넘겼다. 나머지는 모두 새 기억으로 추가했다.
- 정보가 바뀌어도(이사, 호칭 변경) 옛 기억과 새 기억이 나란히 남았다. 기억을 고치는 경로는 사용자가 직접 정정할 때(`memory/user-control.ts`)뿐이었다.
- "잊어줘"는 추출 단계의 요약 문장(`정정: ...`)에만 남고 저장된 기억은 그대로였다.

## 입력

```ts
type UpdateInput = {
  bot: { name: string };
  now: string;                           // 갱신 시각 (ISO). 이번 구간의 마지막 메시지 시각
  people: Array<{ userKey: string; name: string }>;   // 기억 문장 속 이름 ↔ userKey (고정 가명)
  existing: StoredMemory[];              // 이미 저장된 기억 (active만)
  incoming: IncomingMemory[];            // Lean Extract가 이번 구간에서 뽑은 기억
  messages: ChatMessage[];               // 이번 구간 대화. "잊어줘"의 범위처럼 맥락이 필요할 때 본다
};

type StoredMemory = {
  id: string;
  subject: MemorySubject;                // Lean Extract와 같다 (user / channel / self)
  content: string;
  category: MemoryCategory;
  importance: 1 | 2 | 3 | 4 | 5;
  occurrenceCount: number;               // 반복 강화된 횟수 (처음 저장 = 1)
  createdAt: string;
  updatedAt: string;
};

type IncomingMemory = ExtractedMemory & { id: string };   // Lean Extract 출력 + 번호
```

## 출력

```ts
type UpdateDecision = {
  incoming: string;                      // IncomingMemory.id
  action: "add" | "reinforce" | "revise" | "forget" | "skip";
  targets: string[];                     // 대상 StoredMemory.id
  content?: string;                      // revise일 때 새 기억 문장
};
type UpdateOutput = { decisions: UpdateDecision[] };   // incoming마다 정확히 1개
```

| action | 뜻 | targets | 적용 (`apply.ts`, 코드가 한다) |
|---|---|---|---|
| `add` | 처음 보는 정보. 새 기억으로 저장 | 없음 | 새 기억 추가 |
| `reinforce` | 이미 있는 기억과 같은 내용 | 정확히 1개 | 횟수 +1, 중요도 규칙(결정 2) |
| `revise` | 기존 기억이 바뀌거나 더 구체적이 됨. 합쳐서 새 문장으로 교체 | 1개 이상 | `content`로 새 기억을 만들고 대상은 `superseded` (결정 1) |
| `forget` | "잊어줘" 요청. 대상 기억을 지운다 | 0개 이상 | 대상은 `forgotten`, 요청 자체는 경계 기억으로 추가 (결정 3) |
| `skip` | 저장하지 않는다 (같은 배치 안의 중복 등) | 없음 | 아무것도 안 함 |

- 중요도와 횟수는 모델이 정하지 않는다. 코드가 결정 2의 규칙으로 계산한다.
- 기억을 지우는 일은 없다. `superseded`, `forgotten`은 상태만 바꾸고 이력으로 남긴다.

## 품질 기준 (측정 항목)

| 항목 | 정의 |
|---|---|
| 정확도 | incoming 중 action과 targets가 정답과 모두 맞은 비율 (마이크로 평균). 주 지표 |
| action별 precision·recall | 5가지 action 각각. 특히 reinforce·revise·forget의 recall |
| 기억 훼손 | 정답은 add·reinforce·skip인데 revise·forget을 고른 수, 또는 revise·forget의 대상을 틀린 수. **멀쩡한 기억을 바꾸거나 지운 것**이라 가장 나쁜 오류다 |
| 중복 방치 | 정답은 reinforce·revise인데 add를 고른 수. 같은 사실이 두 번 저장된다 |
| 잊기 실패 | 정답은 forget인데 다른 action을 고른 수 |
| 형식 오류 | JSON 실패, incoming 누락·중복, 없는 id, targets 개수 규칙 위반, revise에 content 없음 |
| (판정) revise 문장 품질 | revise가 맞은 쌍에서 새 문장이 대상 기억과 새 정보를 모두 담았는지. LLM 판정, 아직 구현 전 |

## 실행 결과 형식

Lean Extract와 같은 구조다.

```
data/runs/update/<runId>/        (git 제외)
  meta.json               { runId, system, model, promptVersion, createdAt }
  outputs/<caseId>.json   { caseId, raw, output: UpdateOutput | null, error? }
  score.json, score.md    채점기가 쓴다
```

## 골든셋

`data/golden/update/*.json` (실제 대화 포함 → git 제외)

```ts
type GoldenUpdateCase = {
  id: string;                            // up-001
  source: { snapshot: string; chatId: string; windowIndex: number; extractRun: string };
  input: UpdateInput;
  expected: Array<{
    incoming: string;
    action: UpdateAction;
    targets: string[];
    content?: string;                    // revise 정답 문장 (의미만 맞으면 된다)
    alsoAccept?: Array<{ action: UpdateAction; targets: string[] }>;   // 둘 다 맞는 경우
  }>;
  notes?: string;
  labeledBy: "human" | "draft";
};
```

### 케이스 만드는 법 (app.db 유실 대응)

Erica의 실제 기억 저장소(app.db)가 사라져서 기존 기억 목록을 새로 만든다.
1. 서리 대화방(Lean Extract 결정 9)의 모든 구간에 lean-v4를 돌린다 (`pnpm extract-all:update`).
2. 대화방마다 구간을 시간 순으로 놓고, k번째 구간을 고르면 **1~(k-1)번째 구간의 추출 결과를 쌓은 것**이 기존 기억, k번째 구간의 추출 결과가 새 기억이다.
3. 쌓을 때는 주인과 문장이 글자까지 같은 것만 합친다(Erica 방식). 그래서 기존 기억에도 비슷한 문장이 섞여 있다. Erica 운영 DB와 같은 상태다.
4. 기존 기억은 최근 40개까지만 넣는다.
5. 새 기억의 주인이 기존 기억에도 있는 케이스(겹칠 가능성이 있는 것)를 절반 이상 뽑는다. 겹치지 않으면 정답이 거의 add라서 변별력이 없다.

## Erica 기준선

`erica-baseline.ts`. LLM을 쓰지 않는다.
- 같은 주인(Erica `scope` + `subjectUserKey`) 안에서 내용 지문(`memoryFingerprint`)이 같은 기존 기억이 있으면 reinforce, 없으면 add.
- 같은 배치 안에서 앞의 새 기억과 지문이 같으면 skip (Erica는 대기 후보끼리 합쳤다).
- Lean의 기억에는 제목이 없어서 지문은 내용만으로 만든다.
- 임베딩 0.94 검토 단계는 재현하지 않는다. 사람 검토로 넘기는 단계라 자동 판단이 아니고, 이 환경에는 임베딩 API 키가 없다. 보고서에 이 차이를 적는다.

## 첫 목표

- 골든셋 약 100개 (dev 40 / holdout 60, 사람 검토 완료)
- Lean이 Erica 기준선보다 정확도가 높고, 기억 훼손이 dev 기준 incoming의 3% 이하일 것
