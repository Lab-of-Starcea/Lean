# Lean

AI 캐릭터 제품(이전 구현: Erica / 캐릭터 "서리")의 핵심 로직을 **작은 모듈로 쪼개서 하나씩 측정·개선**하는 Lab 프로젝트.
빠른 완성보다 검증된 품질이 목표다. 모듈이 모두 준비되면 하나의 제품으로 조립한다.

사용자와는 **한국어**로 대화한다.

## 작업 원칙

- 모듈마다 같은 사이클: **스펙 1장 → 골든셋 → 가장 단순한 기준 구현 → 측정 → 개선 → 결과 기록**.
- 점수 없이 "나아진 것 같다"로 판단하지 않는다. 프롬프트·모델을 바꾸면 같은 골든셋으로 다시 재고 기록한다.
- 무엇을 기억할지, 캐릭터가 어떻게 행동할지는 **제품 결정**이다. 기준이 애매하면 임의로 정하지 말고 사용자에게 묻고, 정해진 것은 문서에 남긴다.
- AI가 단 라벨은 `labeledBy: "draft"`다. 사람이 검토한 것만 `"human"`이며, 확정 점수는 `"human"` 케이스로만 낸다.
  - 예외 (2026-11-30 사용자 결정, Lean Recall부터): 두 모델 라벨러가 따로 달고 갈리면 판정 모델이 정한 라벨은 `"consensus"`다. 사람은 holdout에서 갈린 것, 경계·사생활이 걸린 것, 무작위 10개만 본다. 확정 점수는 `"consensus"`와 `"human"`으로 내고, 무작위 10개의 합의 라벨 정확도를 함께 적는다.
  - 모델 검토 (2026-11-30 사용자 결정, Lean Recall과 Lean Update, 끝에서 끝까지 평가): 사람 대신 모델 검토자가 holdout 전체를 검토한다(`pnpm model-review:recall`, `model-review:update`, `model-review:e2e`). 검토한 라벨은 `labeledBy: "model-review"`. 사람은 검토자가 필수(Update는 결정)를 바꾼 케이스만 본다. 확정 점수에 검토자의 일치율을 함께 적는다.
  - 검토자는 **Opus 5.5 추론 high**(`claude-opus-5-5`, `claude -p --effort high`, 2026-12-01 사용자 결정, Mythos 5.2에서 바꿈). 지난 사람 검토와의 일치율: Update 98.3%(178개 중 175, Mythos 97.2%), Recall 필수 판단 19/19, 라벨 전체 19/19(Mythos 18/19, 14/19). 2026-12-01 전의 model-review 라벨은 Mythos가 검토했다.
  - Lean Extract는 사람이 계속 직접 검토한다. 모델이 초안을 고치면 사람 판단에서 멀어졌다(F1 약 98.8%에서 Mythos 92.8%, Opus high 90.1%). 무엇을 기억할지는 제품 결정이기 때문이다.

## 데이터 규칙 (중요)

- `data/raw/<날짜>/`의 `SSTT.db`(와 예전 `app.db`)는 Erica 운영 DB의 고정 스냅샷이다. **app.db(20261126)는 2026-11-28 iMac 초기화로 유실됐다.** 지금 쓰는 것은 `data/raw/20261020/SSTT.db`다. **실제 사용자 대화**가 들어 있다.
  - 읽기 전용(`chmod 444`)이다. 수정하지 않는다. 열 때는 `node:sqlite`의 `readOnly: true` 또는 `sqlite3 -readonly`.
  - 원본은 `~/Library/Application Support/Erica/`에 있다. 원본은 앱이 사용 중이므로 직접 실험하지 않는다.
- `data/raw/`, `data/golden/`, `data/runs/`, `.env`는 git에서 제외된다. **실제 대화 내용을 커밋하거나, 커밋되는 문서·코드·이슈·PR에 인용하지 않는다.**
- 이 데이터는 로컬(이 Mac)에만 있다. 클라우드 환경에서는 데이터가 필요한 작업(골든셋 검토, 채점 실행)을 할 수 없다. 그런 작업은 로컬 폴더에서 한다.
- API 키는 `.env`(`ANTHROPIC_API_KEY`, 임베딩은 `OPENROUTER_API_KEY`). `.env.example`에는 키 이름만 둔다.

## 구조

```
src/core/snapshot.ts              스냅샷 경로 + (유실된) app.db 읽기
src/core/sstt.ts                  SSTT 스냅샷 읽기 (턴 → ChatMessage, 서리 대화방 필터, 고정 가명)
src/modules/<모듈>/SPEC.md        모듈 스펙 (입출력 계약, 측정 항목)
src/e2e/                          세 모듈을 이어 붙인 끝에서 끝까지 평가 (SPEC.md, LABELING.md)
src/modules/<모듈>/LABELING.md    골든셋 라벨링 기준과 확정된 결정 사항
src/modules/<모듈>/*.ts           구현과 테스트 (*.test.ts, node:test)
scripts/<모듈>/*.ts               샘플링, 검증, 검토 도구 (검토 앱 System 1은 Extract와 Update 탭을 함께 띄운다)
data/README.md                    스냅샷 출처, sha256, 테이블 행 수
assets/brand/                     Lean 로고 (확정). 새로 만드는 페이지·프로그램에는 이 로고를 넣는다
docs/design/macos-native-ui.md    웹 도구 UI 기준 (macOS 네이티브 느낌: 소스 리스트·인스펙터, 시스템 색·글꼴)
```

## 실행

- Node 22.18+ 에서 TypeScript를 빌드 없이 직접 실행한다(type stripping). 그래서 `enum`·`namespace`처럼 타입 제거만으로 지울 수 없는 문법은 쓰지 않고, import 경로에 `.ts`를 붙인다.
- 패키지 매니저는 pnpm.

```bash
pnpm typecheck                    # tsc --noEmit
pnpm test                         # node:test
pnpm sample:extract               # 골든셋 초안 구간 샘플링 (seed 고정, 기존 파일 안 덮어씀, --append N으로 새 구간 덧붙이기)
pnpm draft:extract                # 새 구간 정답 초안 (claude, LABELING.md 전문)
pnpm validate:extract             # 골든셋 형식 검증 + 검토 진행률
pnpm review:extract               # 검토용 마크다운 생성 (data/golden/extract-review.md)
pnpm review-app:extract           # 골든셋 웹 검토 앱 (http://localhost:4173, localhost 전용)
pnpm score:extract <runId>        # 실행 결과 채점 (data/runs/extract/<runId>/score.md, --no-judge면 규칙 항목만)
pnpm baseline:extract             # Erica 기준선 재실행 (ERICA_DIR=Erica 코드 위치, .env 필요)
pnpm run:extract                  # Lean 프롬프트로 골든셋 구간 추출 → data/runs/extract/<runId>/ (.env 필요)
pnpm split:extract                # 자동 개선용 dev/holdout 분할 (--print dev|holdout)

# Lean Update (pnpm 인자 앞에 -- 를 붙이지 않는다)
pnpm extract-all:update           # 서리 대화방 전체 구간에 lean-v4 → 기존 기억 재료 (.env 필요)
pnpm sample:update                # 골든셋 초안 생성 (기존 케이스 유지, 새 케이스는 holdout으로)
pnpm draft:update                 # opus로 정답 초안 (.env 필요)
pnpm validate:update              # 형식 검증 + 검토 진행률
pnpm review-app:update            # 검토 앱 System 1, http://localhost:4173/update
pnpm baseline:update --cases dev  # Erica 지문 기준선 (LLM 없음)
pnpm run:update --system lean-v1 --cases dev
pnpm score:update <runId> --cases dev

# Lean Recall
pnpm store:recall                 # 모든 서리 구간을 시간 순으로 lean-v7 갱신 → 시점별 저장소 (.env 필요)
pnpm pool:recall                  # 후보 시점 200개 → data/golden/recall-pool/
pnpm label:recall --stage a --pool   # 라벨러 A (opus)
pnpm select:recall                # 필수 있음 50 + 빈 시점 50, dev 40 / holdout 60 (대화방 단위)
pnpm label:recall --stage b       # 라벨러 B
pnpm label:recall --stage judge   # 합의는 합치고 갈린 것은 판정 → consensus
pnpm validate:recall
pnpm baseline:recall --cases dev  # Erica 임베딩 기준선 (OPENROUTER_API_KEY)
pnpm run:recall --system lean-v1 --cases dev
pnpm score:recall <runId> --cases dev
pnpm review-queue:recall          # holdout 검토 대상 고정 (갈림, 경계, 무작위 10)
pnpm review-app:recall            # 검토 앱 System 1, http://localhost:4173/recall
pnpm stress:recall                # 큰 저장소 시험 (보이는 기억 60~150개). 이후 RECALL_SET=stress 를 붙여 label/run/score
pnpm run:recall --system lean-v1 --prefilter 30 --cases dev   # 임베딩으로 30개 먼저 거르기

# 끝에서 끝까지 (src/e2e/SPEC.md)
pnpm extract-all:e2e              # Erica 추출을 서리 대화방 전체 구간에 (ERICA_DIR, .env)
pnpm store:recall --update-prompt erica --extract-run erica-compact__claude-sonnet-5-5   # Erica 저장소 (LLM 없음)
pnpm pool:e2e                     # 후보 시점 220개 → data/golden/e2e-pool/
pnpm label:e2e --stage a --pool   # 라벨러 A (정답은 사실 문장)
pnpm select:e2e                   # 필수 있음 70 + 빈 시점 30, dev 40 / holdout 60 (대화방 단위)
pnpm label:e2e --stage b          # 라벨러 B, 이어서 --stage judge
pnpm model-review:e2e --stage labels --cases holdout
pnpm run:e2e --store lean --recall lean-v2 --cases dev     # 저장소 lean|erica, 검색 lean-v2|erica
pnpm judge:e2e <runId> [<runId> ...]                       # 꺼낸 기억 판정 (여러 실행을 모아서)
pnpm model-review:e2e --stage verdicts                     # 옛 정보, 틀림 판정 검토
pnpm attribute:e2e --store lean --cases dev                # 놓친 필수의 단계별 원인
pnpm policy:e2e                                            # 정답 사실마다 Extract 결정상 저장 대상인지 (채점에서 제외 반영)
pnpm score:e2e <runId> [<runId> ...] --cases dev           # --no-policy면 라벨러 정답 그대로
```

## 모듈 로드맵과 현황

모듈마다 "Lean <동사>" 이름을 붙인다(2026-11-28 결정). 폴더·pnpm 스크립트·data 폴더는 동사를 소문자로 쓴다(`extract`). 기억 갱신(1b)은 **Lean Update**(제안).

1. **Lean Extract — 기억 추출** (`src/modules/extract/`) ← 진행 중
   - 1a 대화 → 기억 후보 / 1b 기존 기억과 비교·갱신 / 1c 요약 — 셋을 분리해서 각각 측정
   - 완료: 1a 스펙, 구간 분할(`windows.ts`), 라벨링 결정 25개
   - 2026-11-28 app.db 유실 → 골든셋·기준선 결과도 사라짐. 대화 출처를 SSTT로 바꿔 골든셋을 다시 뽑는다(결정 8·9).
   - SSTT 골든셋 40개 재샘플링·라벨 초안 완료(2026-11-28, 기대 기억 46 · 빈 구간 13 · 함정 190, 연락처·멘션 마스킹)
   - 채점기: `score.ts`·`judge.ts`·`evaluate.ts` (실행 결과 형식과 채점 정의는 SPEC.md). 판정기 정확도 검증은 남음
   - Lean v1 프롬프트 작성됨(`prompts/lean-v1.md`, `lean-v1.ts`), Erica 기준선 실행기(`erica-baseline.ts`)
   - 사람 검토 완료(2026-11-28): 36개 human (서리 의심 4개는 `data/golden/extract-excluded/`로 제외), 기대 기억 41 · 빈 구간 11 · 함정 175
   - 첫 채점(2026-11-28, `prompts/README.md`): Erica recall 51% · precision 60%, lean-v1 recall 73% · precision 56% · 3인칭 0%
   - 골든셋 97개로 확장(dev 36 + holdout 61, 모두 human). 자동 개선 루프(`prompts/AUTO-LOOP.md`)로 lean-v2~v6, **lean-v4 채택**
   - 최종(holdout 61, 2026-11-28): lean-v4 recall 56.7% · precision 74.1% · F1 64.2% · 함정 12 vs Erica 55.2% · 61.9% · 58.4% · 34. SPEC 첫 목표 달성(recall 차이는 1개라 사실상 동률)
   - recall 회복(2026-12-01, `prompts/README.md`): 라벨링 결정 21~25, lean-v8~v10, **lean-v10 채택**. 새 holdout 40개(me-105~144, human): lean-v10 recall 62.5% · precision 83.7% · F1 71.6% vs lean-v4 44.6% · 80.6% · 57.5% vs Erica 39.3% · 56.4% · 46.3% (claude-cli 실행·판정)
   - 끝에서 끝까지 holdout: lean-v10 저장소로 Lean 흐름 F1 48.0% → 56.3%(Erica 55.7%, precision 95 vs 66). 남은 누락은 모두 추출 단계
   - 남음: 관계·감정, 사용자 말투·밈, 지나가듯 말한 취향 누락, 판정기 정확도 검증, 1c
1b. **Lean Update — 기억 갱신** (`src/modules/update/`) ← 첫 목표 달성 (2026-11-28 시작, 11-29 holdout)
   - 새 기억마다 add / reinforce / revise / forget / skip. 결정 8개 확정(LABELING.md)
   - Erica는 갱신 판단이 없었다(글자 같을 때만 강화, 나머지 추가). 기준선 `erica-baseline.ts`
   - 기존 기억 목록은 앞선 구간들의 lean-v4 추출을 쌓아 만든다(app.db 유실)
   - 골든셋 100개(dev 40 + holdout 60, 모두 human), 라벨링 결정 8개. 자동 개선 루프로 lean-v2~v7, **lean-v7 채택**
   - 최종(holdout 101개 새 기억, 2026-11-29, `prompts/README.md`): lean-v7 정확도 94.1%, 훼손 0 vs Erica 74.3%, 중복 방치 22. SPEC 첫 목표 달성
   - 반복 실행은 Max 플랜 `claude -p`(`LLM_BACKEND=claude-cli`, `CLAUDE_BIN`). lean-v7은 이 경로로 쟀다(thinking 켜짐)
   - 동시 실행은 사용량과 상관없이 속도 제한 바로 아래 최고 속도로(2026-11-30 사용자 결정). `scripts/core/llm.ts`의 제한기가 성공하면 늘리고 속도 제한이 나면 절반으로 줄인다. `--concurrency` 기본값은 auto
   - 남음: revise recall 61.5% 개선(v8, 새 holdout 필요), revise 문장 품질 판정기
2. **Lean Recall — 기억 검색** (`src/modules/recall/`) ← 첫 목표 달성 (2026-11-30)
   - 대화 한 시점에 저장된 기억 중 서리가 지금 떠올려야 할 것(최대 5개)을 고른다. 정답은 필수 묶음 + 허용
   - Erica: 지금 메시지 한 줄만 임베딩(text-embedding-3-small)해 유사도 0.85 + 중요도·반복·최신성, 문턱 0.25, 5개. 기준선 `erica-baseline.ts`
   - 저장소는 모든 서리 구간을 시간 순으로 lean-v4 추출 + lean-v7 갱신해서 만든다(`store.ts`). `memory_recall_traces`는 유실
   - 라벨: 두 모델 라벨러 + 판정(`labeledBy: "consensus"`), 사람은 holdout 일부만
   - 2026-11-30 첫 측정: 저장소 257개, 골든셋 83개(dev 41, holdout 42, consensus). 보이는 기억이 보통 4개라 시험이 쉬움. dev: Erica F1 78.8%, lean-v1 100%
   - 큰 저장소 시험(`stress:recall`, 보이는 기억 60~150개)을 더했다. 라벨링 결정 8(말투, 답 길이 요청 기억은 모듈 4가 늘 넣으므로 허용)
   - 자동 개선 루프로 lean-v2~v4, 규칙상 **lean-v2** 선택 (큰 저장소 dev F1 99.1%)
   - holdout(2026-11-30, 결정 8 라벨, `prompts/README.md`): 큰 저장소 lean-v2 F1 93.4%, lean-v1 92.9%, Erica 14.9%. 지금 규모 lean-v1 91.5%, lean-v2 80.0%, Erica 60.4%. 누출 0. holdout 필수 묶음이 9개뿐이라 차이는 1~2개
   - 제품에는 **lean-v2**를 쓴다(2026-11-30 사용자 결정, 잡음이 적은 쪽)
   - holdout2 55개(rc-084~138)를 새로 만들고 기존 holdout을 개선용에 합쳐 lean-v5~v7. 개선용에서는 v6이 가장 높았지만 holdout2에서 v2보다 낮아 v2 유지
   - holdout2 확정(55개, consensus + Mythos 5.2 검토 + 사람 확인 5개, 사람 수용 5/5): 큰 저장소 lean-v2 F1 96.1%, v6 92.0%, v1 89.9%, Erica 32.4%. 지금 규모 v1 97.6%, v2 95.1%, v6 95.1%, Erica 79.3%. 누출 0. **SPEC 첫 목표 달성**, 제품 버전 lean-v2
   - 남음: 지금 규모에서 v2가 v1보다 필수를 2개 더 놓침(29/32 vs 31/32), 지연과 비용 측정(제품 경로)
2+. **끝에서 끝까지 평가** (`src/e2e/`) ← 진행 중 (2026-12-01 시작)
   - Lean(lean-v4 추출, lean-v7 갱신, lean-v2 검색)과 Erica 전체 흐름(Erica 추출, 지문 갱신, 임베딩 검색)을 같은 시점에서 비교. 섞은 두 가지(Lean 저장소 + Erica 검색, Erica 저장소 + Lean 검색)도 잰다
   - 정답은 기억 id가 아니라 사실 문장(필수, 허용, 옛 사실). 라벨러는 저장소를 보지 않고 원본 대화만 본다
   - 옛 정보나 사실과 다른 기억을 꺼내면 "틀린 기억"으로 따로 세고 누출 다음으로 나쁜 오류로 본다(2026-12-01 사용자 결정)
   - 놓친 필수는 추출, 갱신, 검색 중 어디서 잃었는지 나눈다
   - 골든셋 100개(dev 42 consensus, holdout 58 model-review), 필수 있는 시점 57개
   - 첫 측정(Extract 결정 반영 전): dev Lean 14.6%, Erica 34.1%, Erica 저장소 + lean-v2 48.8%. Lean 추출 누락 34개 중 21개는 Extract 결정이 저장하지 않기로 한 사실(결정 15, 1 등)이어서, 평가 정답도 Extract 결정을 따르기로 했다(2026-12-01 사용자 결정, LABELING.md 결정 2)
3. 턴 분석 · 호감도 — Erica의 척도 불일치(±3 vs ±15), `boundary_category "none"→"rude"` 버그 수정 대상
4. 프롬프트 조립 · 페르소나 일관성

## Erica 참고

- 저장소 `Lab-of-Starcea/Erica`, 로컬 `~/Desktop/Erica`. 참고용이며 수정하지 않는다.
- 기억 추출 원본: `src/lib/engine/compact.ts` (`createCompactDraft`), 정책 `src/lib/memory/policy.ts`, 검색 `src/lib/memory/recall.ts`.
- Erica의 기억 후보 383개 중 379개가 자동 승인됐다. DB의 `approved` 상태는 품질 라벨이 아니다.
