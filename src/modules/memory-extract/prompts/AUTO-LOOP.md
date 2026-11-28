# 자동 개선 루프 (사람 검토 없이 프롬프트 반복 개선)

2026-11-28 사용자 요청으로 정한 절차. 사람이 검토한 골든셋(`labeledBy: "human"`)을 고정 정답으로 두고,
AI가 오답을 분석해 프롬프트를 고치고 다시 재는 것을 반복한다.

## 과적합 막기

- `pnpm split:memory-extract`로 분할을 고정한다. **dev = 지금 검토가 끝난 36개**, **holdout = 새로 뽑아 검토하는 약 64개**(골든셋을 약 100개로 늘리기로 2026-11-28 결정). 분할은 바꾸지 않는다.
- holdout은 사람이 검토를 마친(`human`) 케이스만 센다. 목록: `pnpm split:memory-extract --print dev|holdout`.
- 반복 중에는 **dev만** 실행·채점하고 dev의 오답만 본다. holdout의 대화·라벨·점수는 보지 않는다.
- holdout은 마지막에 고른 버전과 Erica 기준선을 **한 번만** 잰다. 보고하는 최종 점수는 holdout 점수다.
- 프롬프트에는 **일반 규칙만** 쓴다. 골든셋 대화 문장, 사용자 표현, 특정 케이스 내용을 옮겨 적지 않는다(과적합이자 실제 대화 유출이다. 프롬프트 파일은 커밋된다).
- 라벨링 기준(LABELING.md)을 바꾸지 않는다. 기준이 애매해서 생긴 오답은 사용자에게 묻는다.

## 한 번의 반복

1. `lean-vN.md`의 dev 채점 결과(score.json, 판정 로그)에서 놓친 기억·잘못 뽑은 것·함정 위반을 유형별로 센다.
2. 가장 큰 오답 유형 1~2개를 겨냥해 `lean-v(N+1).md`를 만든다. 무엇을 왜 바꿨는지 README에 적는다.
3. `pnpm extract:memory-extract --prompt lean-v(N+1) --cases <dev>` → `pnpm score:memory-extract <runId> --cases <dev>`.
4. README 표에 dev 점수를 적는다. 나빠진 버전도 지우지 않고 남긴다.

## 멈추는 조건

- dev에서 recall·precision 둘 다 Erica 기준선(dev)을 넘고, 직전 버전보다 F1이 좋아지지 않으면 멈춘다. 또는
- 최대 **6번** 반복. 그 안에 못 넘으면 가장 좋은 버전으로 holdout을 잰다.
- 고를 버전: dev에서 Erica를 recall·precision 모두 넘는 버전 중 F1이 가장 높은 것. 없으면 F1이 가장 높은 것.

## 주의

- 정답지 초안과 판정기가 모두 Claude다. 점수가 Claude 쪽으로 기울 수 있다. 판정기 정확도는 따로 검증해야 한다.
- holdout 결과는 검토가 끝난 뒤에만 낸다. 그 전에는 dev 점수만 있고, dev 점수는 프롬프트를 거기에 맞춰 고쳤으므로 최종 점수가 아니다.
