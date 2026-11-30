# 자동 개선 루프 — Lean Recall

Lean Extract, Update의 루프와 같은 방식이다. 모델 라벨(consensus, human) dev 케이스를 고정 정답으로 두고, AI가 오답을 분석해 프롬프트를 고치고 다시 잰다.

## 무엇을 겨냥하나 (2026-11-30)

지금 규모(보이는 기억 3~10개)에서는 lean-v1이 dev 100%, holdout F1 94.0%라 고칠 여지가 거의 없다. 루프는 **큰 저장소 시험**(`RECALL_SET=stress`, 보이는 기억 60~150개)의 dev를 기준으로 돈다. lean-v1의 약점은 빈 시점에서 기억을 꺼내는 것(17/28)과 그로 인한 precision이다.

## 과적합 막기

- 분할은 `data/golden/recall-split.json`으로 고정한다. 두 시험이 같은 분할을 쓴다.
- 반복 중에는 **dev만** 실행하고 채점하고 오답을 본다. holdout의 대화, 정답, 점수는 보지 않는다.
- holdout은 마지막에 고른 버전만 한 번 잰다 (큰 저장소 시험과 지금 규모 둘 다). Erica와 lean-v1의 holdout 결과는 이미 있다.
- 프롬프트에는 **일반 규칙만** 쓴다. 골든셋의 대화 문장, 기억 문장, 사용자 표현, 특정 케이스 내용을 옮기지 않는다. 프롬프트 파일은 커밋된다.
- 라벨링 기준(LABELING.md)을 바꾸지 않는다. 기준이 애매해서 생긴 오답은 사용자에게 묻는다.

## 한 번의 반복

1. `lean-vN`의 큰 저장소 dev score.md에서 놓친 필수, 잡음, 빈 시점 실패를 유형별로 센다 (예: 화제만 비슷한 기억, 오래된 계획, 기본 신상).
2. 가장 큰 오답 유형 1~2개를 겨냥해 `prompts/lean-v(N+1).md`를 만든다. 무엇을 왜 바꿨는지 `prompts/README.md`에 적는다.
3. `RECALL_SET=stress pnpm run:recall --system lean-v(N+1) --cases dev` 후 `RECALL_SET=stress pnpm score:recall lean-v(N+1)__claude-sonnet-5-5__stress-dev --cases dev`
4. 지금 규모 dev도 잰다: `pnpm run:recall --system lean-v(N+1) --cases dev`, `pnpm score:recall lean-v(N+1)__claude-sonnet-5-5__dev --cases dev`
5. README 표에 두 점수를 적는다. 나빠진 버전도 지우지 않는다.

## 고를 버전과 멈추는 조건

- 조건: 지금 규모 dev F1이 98% 이상이고 누출 0.
- 고를 버전: 조건을 만족하는 버전 중 큰 저장소 dev F1이 가장 높은 것. 같으면 빈 시점 정답이 많은 것.
- **2번 연속** 고를 버전의 큰 저장소 dev F1이 오르지 않으면 멈춘다. 또는 최대 **6번** 반복(v2~v7).
- 멈추면 고른 버전으로 holdout을 한 번 잰다: `RECALL_SET=stress pnpm run:recall --system <버전> --cases holdout`, `pnpm run:recall --system <버전> --cases holdout`. 큰 저장소 holdout의 Erica와 lean-v1도 이때 함께 잰다.

## 2단계: v5 루프와 holdout2 (2026-11-30 사용자 결정)

제품 버전은 lean-v2로 정했다. v2는 잡음을 거의 없앴지만 필수를 더 놓친다. 이 단계는 v2의 "고르지 않는 것" 규칙을 유지하고 놓친 필수의 일반 유형을 겨냥한다.

- **새 holdout(holdout2)**: 기존 골든셋 83개의 시점을 뺀 새 후보에서 뽑는다(`RECALL_POOL_DIR=data/golden/recall-pool-h2 pnpm pool:recall --exclude-golden --seed 20261201 --per-window 5 --per-chat 20 --count 300`, 라벨러 A, `select:recall --into holdout2`). 필수 있음 약 25 + 빈 시점 약 25. 같은 케이스의 큰 저장소 버전도 `stress:recall`로 만든다. 분할 파일의 `holdout2`.
- **개선용 dev**: 기존 dev와 holdout을 합친 83개(`--cases dev+holdout`). 이제 숨기는 것은 holdout2뿐이다.
- **기준**: 큰 저장소 dev+holdout F1. **가드**: 지금 규모 dev+holdout 필수 recall이 lean-v1 이상(95.7%), 누출 0.
- v5~v7, 2번 연속 개선 없으면 멈춘다. 고른 버전, lean-v2, lean-v1, Erica를 holdout2(지금 규모, 큰 저장소)에 한 번씩 잰다.
- holdout2 검토 대상은 `pnpm review-queue:recall --split holdout2`(갈림, 경계 필수, 무작위 10), 검토 앱은 `RECALL_REVIEW_SPLIT=holdout2 pnpm review-app:recall`.
