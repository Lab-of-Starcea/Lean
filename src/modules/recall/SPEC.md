# Lean Recall — 기억 검색 (모듈 2)

> 대화의 한 시점에서, 저장된 기억 가운데 **서리가 지금 답할 때 알고 있어야 하는 것**을 고른다.
> 기억을 뽑는 일(Lean Extract)과 고치는 일(Lean Update)은 이 모듈의 책임이 아니다.
> 고른 기억을 프롬프트에 어떻게 넣을지는 모듈 4(프롬프트 조립)의 일이다.

## 왜 따로 재나

Erica의 검색(`Erica src/lib/memory/recall.ts`, `memory/policy.ts`)은 이렇다.
- 검색어는 **지금 사용자 메시지 한 줄**뿐이다. 앞 대화를 보지 않아서 "그거 어떻게 됐어?"처럼 짧거나 앞을 가리키는 말에는 맞는 기억을 찾기 어렵다.
- 메시지를 임베딩(기본 `text-embedding-3-small`)으로 바꿔 기억과 코사인 유사도를 잰다.
- 점수 = 유사도 × 0.85 + 중요도 × 0.08 + 반복 횟수 × 0.04 + 최신성(180일) × 0.03.
- 점수 0.25 미만은 버린다. 메시지가 4글자 이하면 0.45 미만을 버린다.
- 최대 5개. 중요도 2 이하는 2개까지만.
- 보이는 범위: 개인 기억은 그 사람과 대화할 때만, 대화방 기억은 그 방에서만, 서리 자신의 기억은 언제나.
- Mercury Decide 재정렬은 선택 기능이고 외부 서비스라 재현하지 않는다.
- 검색 기록(`memory_recall_traces`)은 app.db와 함께 사라져서 실제 검색 결과를 정답으로 쓸 수 없다.

## 입력

```ts
type RecallInput = {
  bot: { name: string };
  now: string;                           // 이 시점의 시각 (ISO)
  chatId: string;
  speaker: { userKey: string; name: string };   // 지금 말한 사람
  people: Array<{ userKey: string; name: string }>;
  messages: ChatMessage[];               // 이 시점까지의 최근 대화 (마지막이 지금 메시지)
  memories: RecallMemory[];              // 보이는 범위를 통과한 active 기억. id는 r번호
};

type RecallMemory = {                    // Lean Update의 StoredMemory + chatId
  id: string; subject: MemorySubject; chatId: string; content: string; category: MemoryCategory;
  importance: 1 | 2 | 3 | 4 | 5; occurrenceCount: number; createdAt: string; updatedAt: string;
};
```

## 출력

```ts
type RecallOutput = { ids: string[] };   // 고른 기억 id, 중요한 순서. 최대 5개 (Erica와 같게)
```

- 보이는 범위 규칙(사생활)은 **코드가 먼저 거른다**. 모델에게는 볼 수 있는 기억만 준다. 그래도 측정은 따로 한다(아래 사생활 누출).

## 정답

시점마다 기억을 셋으로 나눈다. 자세한 기준과 결정은 LABELING.md.
- **필수**: 모르면 답이 틀리거나, 어색하거나, 사용자가 서운할 기억 (예: 사용자가 "시험 끝났어"라고 할 때 "다음 주 시험" 기억)
- **허용**: 있으면 답이 조금 나아지지만 없어도 괜찮은 기억. 골라도 감점하지 않는다
- 나머지: 관련 없음. 고르면 잡음

필수 기억이 하나도 없는 시점(빈 시점)도 넣는다.

## 품질 기준 (측정 항목)

| 항목 | 정의 |
|---|---|
| 필수 recall | 필수 묶음 중 하나라도 고른 비율 (마이크로 평균). 주 지표 |
| precision | 고른 기억 중 필수 또는 허용인 비율 |
| 빈 시점 정답률 | 빈 시점에서 아무것도 고르지 않았거나 허용만 고른 비율 |
| 사생활 누출 | 볼 수 없는 기억(다른 사람의 개인 기억, 지운 기억)을 고른 수. 가장 나쁜 오류 |
| 지연과 비용 | 시점당 걸린 시간(p50, p95)과 토큰 수. 매 턴 돌아가므로 따로 기록한다 |
| 형식 오류 | JSON 실패, 없는 id, 6개 이상 |

## 골든셋

`data/golden/recall/*.json` (실제 대화 포함, git 제외)

```ts
type GoldenRecallCase = {
  id: string;                            // rc-001
  source: { snapshot: string; chatId: string; windowIndex: number; messageId: string };
  input: RecallInput;
  hidden: RecallMemory[];                // 보이지 않는 기억 (같은 방 다른 사람의 개인 기억, x번호). 누출 측정용
  expected: { required: string[][]; allowed: string[] };   // required는 묶음. 묶음 안 하나만 골라도 맞다
  labels?: { a?; b?; agreed?; adjudication? };   // 두 라벨러의 원래 답과 판정
  notes?: string;
  labeledBy: "draft" | "consensus" | "human";
};
```

### 케이스 만드는 법

1. **저장소 재생** (`pnpm store:recall`): 서리 대화방의 모든 구간(Lean Update가 만든 lean-v4 extract-all)을 **모든 방을 통틀어 시간 순으로** 따라가며 lean-v7로 갱신한다. 개인 기억은 방을 넘어 이어진다(Erica와 같다). 같은 주인을 건드리는 구간끼리만 순서대로 처리하고 나머지는 동시에 돈다. 기억마다 상태 변화 이력을 남겨 어느 시점의 모습이든 꺼낼 수 있다. lean-v7 응답이 두 번 실패한 구간은 Erica 지문 방식으로 처리하고 기록한다.
2. **후보 시점** (`pnpm pool:recall`): 구간마다 사용자 메시지를 3개까지 무작위로 고른다. 그 직전 저장소에서 말한 사람에게 보이는 기억이 3개 이상이면 후보. 최근 대화는 그 메시지까지 최대 12개. 200개, 대화방당 10개까지. (처음엔 기억 8개 이상, 구간당 1개였는데 저장소가 작아 후보가 14개뿐이었다. 2026-11-30)
3. **라벨러 A** (`pnpm label:recall --stage a --pool`)로 후보 전체에 초안을 달고, **고르기** (`pnpm select:recall`)로 필수 있는 시점 50, 빈 시점 50을 뽑는다. dev 40 / holdout 60은 대화방 단위로 나눈다.
4. **라벨러 B, 판정** (`--stage b`, `--stage judge`). LABELING.md "라벨 만드는 법".

## Erica 기준선

`erica-baseline.ts`. Erica의 점수 식과 문턱값, 개수 제한을 그대로 옮기고 임베딩은 같은 `text-embedding-3-small`을 OpenRouter(`openai/text-embedding-3-small`, `/api/v1/embeddings`, `OPENROUTER_API_KEY`)로 부른다. 차원 수도 Erica와 같게 맞춘다. 검색어는 Erica처럼 지금 메시지 한 줄만.
- 중요도 1은 14일, 2는 30일 뒤 만료되는 Erica 규칙도 적용한다(마지막 갱신부터 센다, 근사). 만료 때문에 놓친 기억이 생기면 보고서에 따로 적는다.
- 임베딩 대상은 Erica가 "제목\n내용"이었지만 Lean 기억엔 제목이 없어 내용만 쓴다.
- 임베딩은 `data/runs/recall/embeddings.json`에 캐시한다.

## Lean v1

- 최근 대화 몇 턴과 볼 수 있는 기억 목록 전체를 주고 모델이 고른다.
- 자동 개선 루프(Extract, Update와 같은 방식, `claude -p`)로 프롬프트를 고친다.
- 기억이 많아지면 목록 전체를 줄 수 없으므로, 임베딩으로 먼저 30개쯤 거르고 작은 모델로 고르는 방식도 같은 골든셋으로 비교한다.

## 첫 측정에서 알게 된 것 (2026-11-30)

Lean으로 뽑고 고친 저장소는 291구간 전체에서 기억 257개뿐이라, 한 사람에게 보이는 기억이 보통 4개(3~10개)다. 이 규모에서는 lean-v1이 dev 전부를 맞혔고 두 라벨러도 83개 모두 일치했다. 지금 골든셋은 실제 규모의 결과로 남기고, 변별력은 아래 큰 저장소 시험으로 잰다.

## 큰 저장소 시험 (2026-11-30 사용자 결정)

`pnpm stress:recall` → `data/golden/recall-stress/` (같은 id, 같은 분할). `RECALL_SET=stress`를 붙이면 모든 recall 스크립트가 이 시험을 쓴다.
- 지금 골든셋의 케이스마다 다른 사람들의 실제 개인 기억을 섞어 보이는 기억을 60~150개로 늘린다. 섞은 기억은 지금 말한 사람의 것처럼 주인을 바꾸고 문장 속 가명도 바꾼다. 시점보다 늦은 날짜는 시점 직전으로 당긴다.
- 섞은 기억 때문에 정답이 바뀔 수 있어서 두 라벨러와 판정을 다시 돌린다.
- 비교: Erica 임베딩, lean-v1(전체 목록), lean-v1에 임베딩으로 먼저 30개만 거른 것(`--prefilter 30`, 검색어는 최근 메시지 3개).
- 한계: 섞은 기억은 다른 사람의 삶이라 지금 대화와 이어질 일이 드물다. 그래서 실제로 기억이 많이 쌓인 사람보다 쉬울 수 있다. 결과에 이 점을 적는다.

## 사람 검토

`pnpm review-queue:recall`로 holdout의 검토 대상(갈림, 경계 기억이 정답에 든 것, 무작위 10개)을 `data/golden/recall-review.json`에 고정하고, `pnpm review-app:recall` → http://localhost:4173/recall (System 1의 Recall 탭)에서 본다. 확인한 케이스는 `labeledBy: "human"`이 되고 고쳤는지가 `labels.review.changed`에 남는다. `pnpm validate:recall`이 무작위 표본의 합의 라벨 정확도를 보여 준다.

## 실행 결과 형식

Lean Extract, Update와 같다. `data/runs/recall/<runId>/meta.json`, `outputs/<caseId>.json` `{ caseId, raw, output: RecallOutput | null, error?, latencyMs?, usage? }`, `score.json`, `score.md`.

## 첫 목표

- 골든셋 약 100개 (dev 40 / holdout 60, consensus 이상)
- Lean이 Erica보다 필수 recall이 높고 precision이 같거나 높을 것, 사생활 누출 0
