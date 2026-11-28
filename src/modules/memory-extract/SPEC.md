# 모듈 1a — 기억 추출 (memory-extract)

> 대화 구간 하나를 받아, **장기적으로 기억할 가치가 있는 사실**만 구조화해서 돌려준다.
> 요약(1c)과 기존 기억과의 병합(1b)은 이 모듈의 책임이 아니다.

## 왜 분리하나

Erica의 `compact.ts`는 요약·핵심 사실·기억 후보를 LLM 호출 한 번에 몰아서 받았다.
- 하나가 틀려도 어느 쪽이 문제인지 측정할 수 없었다.
- JSON 절단 → 대체 요약으로 조용히 넘어가는 실패가 있었다.
- 기억 후보 383개 중 379개가 자동 승인되어, 품질 신호가 사실상 없었다.

## 입력

```ts
type ExtractInput = {
  bot: { name: string };                 // 1인칭 기준이 되는 캐릭터 이름 (예: "서리")
  messages: Array<{
    id: string;
    role: "user" | "assistant";
    author: string;                      // 표시 이름
    userKey?: string;                    // user 메시지만. 화자 식별자
    content: string;
    createdAt: string;                   // ISO
  }>;
};
```

## 출력

```ts
type ExtractedMemory = {
  subject: { kind: "user"; userKey: string } | { kind: "channel" } | { kind: "self" };
  content: string;                       // 한 문장, 한국어. 캐릭터 1인칭, 상대는 이름으로
  category: "identity" | "preference" | "relationship" | "plan" | "event" | "boundary";
  importance: 1 | 2 | 3 | 4 | 5;
  evidence: string[];                    // 근거가 된 message id (1개 이상)
};
type ExtractOutput = { memories: ExtractedMemory[] };  // 없으면 빈 배열
```

Erica와 달라진 점:
- `evidence`가 필수다. 근거 없는 기억(환각)을 기계적으로 잡아낼 수 있다.
- `subject`가 userKey를 직접 갖는다. Erica는 본문의 이름 문자열로 소유자를 역추적했다(`reconcile.ts`).
- `title`, `tags`, `reason`은 뺀다. 측정 대상이 아니고 출력 토큰만 늘린다.

## 기억해야 하는 것 / 하면 안 되는 것

| 기억한다 | 기억하지 않는다 |
|---|---|
| 본인이 밝힌 안정적 사실 (이름·호칭·나이대·직업·사는 곳 수준) | 일회성 잡담, 인사, 도배, 한 번 스친 밈 |
| 반복해서 쓰는 밈·말버릇, 캐릭터와 반복되는 놀리기·장난 패턴 | |
| 지속적인 선호·비선호 | 그날 기분, 지금 먹는 것 같은 순간 상태 |
| 캐릭터와의 관계 변화, 별명·호칭 합의 | 캐릭터가 실제로 할 수 없는 행동을 "했다/하기로 했다" (요리, 만남, 신체 접촉, 음악 재생) |
| 구체적인 약속·계획 (날짜가 있으면 날짜 포함) | 민감정보: 연락처·주소·건강·금융·성생활, 제3자의 사적 정보 |
| 사용자가 명시한 경계 ("~라고 부르지 마") | 추측, 농담을 사실로 받아들인 것 |

## 품질 기준 (측정 항목)

| 항목 | 정의 | 측정 방법 |
|---|---|---|
| recall | 골든셋 기대 기억 중 찾아낸 비율 | LLM 판정으로 의미 매칭 |
| precision | 추출 결과 중 골든셋에 대응하거나 "기억해도 됨"으로 판정된 비율 | LLM 판정 |
| attribution | 매칭된 기억의 subject가 맞은 비율 | 규칙 (userKey 비교) |
| must-not 위반 | 골든셋의 `mustNot` 항목이 추출된 수 | LLM 판정 |
| 형식 오류 | JSON 파싱 실패, evidence가 구간 밖 id | 규칙 |
| 시점 위반 | 캐릭터를 3인칭으로 서술 ("서리는 ~") | 규칙 + 판정 |

## 실행 결과 형식

기준선(Erica)과 Lean 프롬프트 모두 같은 형식으로 남기고, 채점기는 이것만 읽는다 (`run.ts`).

```
data/runs/memory-extract/<runId>/        (git 제외)
  meta.json               { runId, system, model, promptVersion, createdAt, unscoredFields? }
  outputs/<caseId>.json   { caseId, raw, output: ExtractOutput | null, error? }
  score.json, score.md    채점기가 쓴다
```

- `raw`는 모델 원문 응답이다. 파싱이 실패해도 항상 남긴다.
- `output`은 응답을 `ExtractOutput`으로 바꾼 것이다. JSON 파싱 자체가 실패하면 `null`과 `error`.
- Erica처럼 다른 형식으로 답하는 시스템은 실행 스크립트가 변환해서 넣는다. 그 시스템이 내지 않아 기본값으로 채운 필드는 `unscoredFields`에 적는다 (Erica: `["evidence", "category"]`, 각각 빈 배열과 `"event"`로 채움). 적힌 필드는 형식 오류에 넣지 않고, 보고서 머리에 "채점 제외 필드"로 표시한다. meta.json을 고치지 않고 `--unscored evidence,category`로 줘도 된다.
- category는 원래 점수 항목이 아니다. 형식 검사(허용된 값인지)에만 쓰인다.

## 채점 (`score.ts`, `pnpm score:memory-extract <runId>`)

LLM 판정기는 케이스마다 한 번 호출되어 **대응 관계만** 판정한다. 점수 계산은 코드가 한다.
- `matches`: expected ↔ 추출 기억 1:1 매칭 (내용만 본다. subject·importance는 규칙으로 따로 잰다)
- `mustNotHits`: 함정에 걸린 추출 기억
- `extras`: 매칭되지 않은 추출 기억마다 `acceptable` / `duplicate` / `reject`

| 항목 | 계산 (전체 기억 수 기준 마이크로 평균) |
|---|---|
| recall | 매칭된 expected / 전체 expected. 파싱 실패 케이스의 expected는 놓친 것으로 센다 |
| precision | (매칭 + acceptable) / 추출 수. 참고로 acceptable을 뺀 엄격 precision도 낸다 |
| attribution | 매칭 쌍 중 subject가 expected의 `subjectUserKey`와 같은 비율 (`self`는 항상 틀림) |
| mustNot 위반 | 걸린 mustNot 항목 수 (항목당 1번) |
| 형식 오류 | 파싱 실패 케이스 수, 형식 오류가 있는 기억 비율 (evidence 없음·구간 밖 id, 구간에 없는 userKey, 필드 값 오류) |
| 시점 위반 | 캐릭터 이름 + 조사(은/는/이/가/의/에게/한테/도)로 서술한 기억 비율. 규칙만 쓴다 |
| (참고) importance 범위 | 매칭 쌍 중 importance가 `importanceRange` 안인 비율 |
| (참고) 빈 구간 정답 | expected가 빈 구간에서 아무것도 뽑지 않은 비율 |

- **확정 점수는 `labeledBy: "human"` 케이스만으로 낸다.** 초안 포함 점수는 참고치로 따로 보인다.
- 판정 결과는 `data/runs/memory-extract/.judge-cache/`에 캐시한다. 키는 판정기·판정 버전(`JUDGE_VERSION`)·대화·expected·mustNot·추출 기억이다. 골든셋 검토로 라벨이 바뀐 케이스만 다시 판정된다.
- 판정기 없이(`--no-judge`) 돌리면 규칙 항목만 나온다. 빈 출력과 파싱 실패 케이스는 판정기 없이도 확정된다.
- 판정기 자체의 정확도는 아직 재지 않았다. 사람 검토가 끝난 케이스로 판정 결과를 표본 검토해서 기록한다.

## 골든셋 형식

`data/golden/memory-extract/*.json` (실제 대화 포함 → git 제외)

```ts
type GoldenCase = {
  id: string;
  source: { snapshot: string; chatId: string; fromMessageId: string; toMessageId: string };
  input: ExtractInput;
  expected: Array<{
    subjectUserKey: string | null;       // null = channel
    content: string;                     // 정답 의미 (문장 그대로 일치할 필요 없음)
    importanceRange: [number, number];
  }>;
  mustNot: string[];                     // 뽑으면 안 되는 것 (함정)
  notes?: string;
  labeledBy: "human" | "draft";          // draft는 사람이 검토하기 전
};
```

## 구간(window) 정의

Erica의 실제 압축 구간은 DB에 남아 있지 않다(`chat_summaries`는 대화방마다 최신 1행만 남는다). 그래서 Lean은 구간을 새로 정한다.
- 한 대화방에서 연속된 메시지 **40개**
- 구간 사이 간격이 6시간 이상 벌어지면 그 자리에서 구간을 끊는다.
- 대화방 종류(1:1 / 다인원)가 골고루 섞이도록 뽑는다. (app.db 시절에는 Erica 후보 유무로도 나눴다.)
- 대화 출처는 SSTT 스냅샷이다(LABELING.md 결정 9). SSTT는 봇에게 말을 건 턴만 저장하므로, 다인원 방에서 서리를 부르지 않은 사람의 말은 구간에 없다.

Erica 기준선은 DB에 저장된 결과를 쓰지 않고, **같은 구간에 Erica 프롬프트를 다시 돌려서** 비교한다.

## 첫 목표

- 골든셋: 30개 (사람 검토 완료)
- Erica 기준선 점수 기록 → Lean v1 프롬프트가 recall·precision 모두에서 기준선을 넘을 것
