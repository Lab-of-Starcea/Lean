# 자동 개선 루프 — Lean Update

Lean Extract의 루프(`src/modules/extract/prompts/AUTO-LOOP.md`)와 같은 방식이다. 사람이 검토한 dev 케이스를 고정 정답으로 두고, AI가 오답을 분석해 프롬프트를 고치고 다시 잰다.

## 과적합 막기

- 분할은 `data/golden/update-split.json`으로 고정한다 (dev 40, holdout 60). 바꾸지 않는다.
- 확정 점수는 `labeledBy: "human"` 케이스만으로 낸다. 검토가 취소된(draft로 되돌린) 케이스는 자동으로 빠진다.
- 반복 중에는 **dev만** 실행하고 채점하고 오답을 본다. holdout의 대화, 정답, 점수는 보지 않는다. holdout 실행 결과(`*__holdout`)가 이미 있어도 채점하지 않는다.
- holdout은 마지막에 고른 버전과 Erica 기준선을 **한 번만** 잰다. 그때 holdout의 기존 실행은 정답이 검토된 뒤 다시 채점만 하면 된다.
- 프롬프트에는 **일반 규칙만** 쓴다. 골든셋의 대화 문장, 기억 문장, 사용자 표현, 특정 케이스 내용을 옮기지 않는다. 프롬프트 파일은 커밋된다.
- 라벨링 기준(LABELING.md)을 바꾸지 않는다. 기준이 애매해서 생긴 오답은 사용자에게 묻는다.

## 시작

1. `pnpm baseline:update --cases dev --run-id erica-fingerprint__dev-human` 후 `pnpm score:update erica-fingerprint__dev-human --cases dev`
2. lean-v1은 이미 실행돼 있다. `pnpm score:update lean-v1__claude-sonnet-5-5__dev --cases dev`로 사람 정답 기준 점수를 다시 낸다.

## 한 번의 반복

1. `lean-vN`의 dev score.md에서 틀린 결정을 유형별로 센다. 정답 action 대비 예측 action(혼동표), 기억 훼손, 중복 방치, 잊기 실패, 대상 틀림.
2. 가장 큰 오답 유형 1~2개를 겨냥해 `prompts/lean-v(N+1).md`를 만든다. 무엇을 왜 바꿨는지 `prompts/README.md`에 적는다.
3. `pnpm run:update --system lean-v(N+1) --cases dev` 후 `pnpm score:update lean-v(N+1)__claude-sonnet-5-5__dev --cases dev`
4. README 표에 dev 점수를 적는다. 나빠진 버전도 지우지 않는다.

## 고를 버전과 멈추는 조건

- 조건: dev 기억 훼손이 새 기억의 3% 이하 (SPEC.md 첫 목표).
- 고를 버전: 조건을 만족하는 버전 중 정확도가 가장 높은 것. 같으면 훼손이 적은 것. 조건을 만족하는 버전이 없으면 훼손이 가장 적은 것.
- **2번 연속** 고를 버전의 정확도가 오르지 않으면 멈춘다. 또는 최대 **6번** 반복(v2~v7).

## 주의

- 정답 초안과 시스템이 모두 Claude다. 점수가 Claude 쪽으로 기울 수 있다.
- dev 점수는 프롬프트를 거기에 맞춰 고쳤으므로 최종 점수가 아니다. 보고하는 최종 점수는 holdout 점수다.
- revise 문장 품질은 아직 채점하지 않는다. revise가 늘어나는 버전은 합친 문장을 표본으로 눈으로 확인하고 README에 적는다.
