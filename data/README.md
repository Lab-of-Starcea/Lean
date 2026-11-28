# data

`raw/`는 git에서 제외됩니다(.gitignore). 실제 사용자 대화가 들어 있으니 외부로 내보내지 않습니다.

## 스냅샷 `raw/20261020/` (현재 사용)

- 원본: Erica SSTT 일일 백업 `iCloud Drive/Backups/erica-sstt/snapshots/20261020-043217/SSTT.db`
- 2026-11-28 app.db 유실 뒤 모듈 1a의 대화 출처로 쓴다. 캐릭터 구분 칸이 없어 "라피" 대화가 섞여 있다(LABELING.md 결정 9).
- 데이터 기간: 2026-08-14 ~ 2026-10-17
- 방법: `sqlite3 'file:<원본>?mode=ro&immutable=1' ".backup <대상>"` → `journal_mode=DELETE` → `chmod 444`. `integrity_check` ok
- 크기 30,269,440 bytes

| 파일 | sha256 |
|---|---|
| 사본 `raw/20261020/SSTT.db` | `8031a6cdad9eb6c77c77c5e3a2146a15af0d4c399c588af8497af0277029348f` |
| iCloud 원본 (`.backup`이 헤더를 다시 써서 값이 다르다) | `b4e53c6482ad654b8dcca16dd2816d305f25eafe045ba69dc26cffa5f73fdd38` |

| 테이블 | 행 | 용도 |
|---|---|---|
| sstt_turns | 16,201 | 턴 메타 (chat_id, user_key, 시각 ms). Discord 14,115 · Studio 2,086 |
| sstt_inbound | 16,201 | 사용자 메시지 (resolved_text) |
| sstt_outcome | 15,287 | 봇 답장 (assistant_text) |
| sstt_media | 192 | 첨부 |

## 스냅샷 `raw/20261126/` (유실, 2026-11-28)

iMac 초기화로 사본이 사라졌고 백업도 없다. 아래 기록만 남는다.

- 원본: `~/Library/Application Support/Erica/` (Erica 앱 운영 DB)
- 방법: `sqlite3 -readonly <원본> ".backup <대상>"` → WAL까지 합쳐진 한 시점 사본
- 이후 `journal_mode=DELETE`로 바꾸고 `chmod 444`로 잠금 (읽기 전용 열기: `sqlite3 -readonly`)
- `pragma integrity_check`: 둘 다 ok
- 데이터 기간: 2026-08-14 ~ 2026-10-27

| 파일 | 크기 | sha256 |
|---|---|---|
| app.db | 474MB | `51731a9c1b32aac820d42255a9aa4b7f2029fd0a5023793f90813ab6d9811199` |
| SSTT.db | 30MB | `88bca44fbb90a7e3e1a8ab44185b6288054e818f8dac8b58aa141f2c92fc1966` |

### 주요 테이블 (행 수)

app.db

| 테이블 | 행 | 용도 |
|---|---|---|
| messages | 17,750 | 대화 원문 (chat 207개) |
| memory_candidates | 383 | Erica가 추출한 기억 후보 — 모듈 1 기준선 |
| memories | 375 | 승인된 기억 |
| memory_events | 819 | 승인·반려·병합 이력 |
| chat_summaries | 76 | compact 요약 + key_facts |
| memory_recall_traces | 9,080 | 기억 검색 기록 — 모듈 2 평가 |
| prompt_runs | 8,731 | 조립된 프롬프트와 응답 |

SSTT.db

| 테이블 | 행 | 용도 |
|---|---|---|
| sstt_turns | 16,328 | Discord 턴 메타 |
| sstt_outcome | 15,414 | 턴별 봇 응답 |

실험은 항상 이 고정본으로만 돌립니다. 새 스냅샷을 뜨면 날짜 폴더를 새로 만들고 이 표를 추가합니다.
