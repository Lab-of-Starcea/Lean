# macOS 네이티브 느낌 UI 레퍼런스 (Lean 웹 도구용)

2026-11-26 정리. Lean의 로컬 웹 도구(골든셋 검토 앱 등)를 "애플 네이티브 앱처럼" 만들 때 쓰는 기준.
적용 예: `scripts/memory-extract/review-app.html`.

## 1. 출처

| 주제 | 링크 |
|---|---|
| 분할 보기 (사이드바·콘텐츠·인스펙터) | https://developer.apple.com/design/human-interface-guidelines/split-views |
| 레이아웃 | https://developer.apple.com/design/human-interface-guidelines/layout |
| 색 | https://developer.apple.com/design/human-interface-guidelines/color |
| 다크 모드 | https://developer.apple.com/design/human-interface-guidelines/dark-mode |
| 머티리얼 (반투명·비브런시) | https://developer.apple.com/design/human-interface-guidelines/materials |
| 타이포그래피 | https://developer.apple.com/design/human-interface-guidelines/typography |
| 레이블 | https://developer.apple.com/design/human-interface-guidelines/labels |
| AppKit UI 요소 색 이름 | https://developer.apple.com/documentation/appkit/ui-element-colors |
| macOS 동적 색 실측값 (비공식, Big Sur·Monterey) | https://gist.github.com/andrejilderda/8677c565cddc969e6aae7df48622d47c |
| 디자인 리소스 (Sketch/Figma 키트, SF 폰트) | https://developer.apple.com/design/resources/ |
| WWDC25 새 디자인 시스템 (Liquid Glass) | https://developer.apple.com/videos/play/wwdc2025/356/ |

HTML 판 HIG 페이지는 자바스크립트가 필요하다. 주소 끝에 `.md`를 붙이면 텍스트로 읽을 수 있다.

## 2. 구조: 소스 리스트 + 콘텐츠 + 인스펙터

- **사이드바(맨 앞 칸)**: 최상위 항목 목록이다. 반투명 회색 배경을 쓰고 행 높이는 28px 안팎이다. 선택한 행은 강조색으로 꽉 채우고 글자는 흰색으로 한다.
- **콘텐츠(가운데)**: 지금 선택한 항목의 본문이다. 배경은 흰색(다크 모드에서는 #1e1e1e)이다.
- **인스펙터(오른쪽)**: 선택한 항목의 속성을 편집하는 칸이다. Keynote·Xcode가 대표적이다. 시스템 설정처럼 "그룹 제목 + 둥근 묶음 상자 + 칸 사이 가는 선" 형태로 만든다.
- HIG 원칙:
  - 각 칸에서 지금 선택한 것을 계속 강조해 둔다.
  - 칸마다 최소·최대 크기를 정한다.
  - 칸 사이 구분선은 1pt(웹에서는 0.5px)로 얇게 한다.
  - 칸을 숨길 수 있게 하고, 툴바 버튼이나 단축키로 다시 열 수 있게 한다.
- **툴바(창 맨 위)**: 제목과 부제를 두고, 주요 동작 버튼은 오른쪽에 둔다. 기본 동작은 버튼 하나만 강조색으로 칠한다(예: "검토 완료").
- HIG는 창 아래쪽에 중요한 컨트롤을 두지 말라고 한다. 저장 버튼은 하단 바가 아니라 툴바에 둔다.

## 3. 색 (CSS 토큰)

HIG는 시스템 색을 하드코딩하지 말라고 한다(OS마다 바뀜). 웹에서는 시스템 색을 직접 쓸 수 없으니 아래 실측 근사값을 토큰으로 만들고, 의미대로만 쓴다(예: 구분선 색을 글자색으로 쓰지 않는다).

| 토큰 | 라이트 | 다크 | AppKit 이름 |
|---|---|---|---|
| 본문 글자 | rgba(0,0,0,.85) | rgba(255,255,255,.85) | labelColor |
| 보조 글자 | rgba(0,0,0,.5) | rgba(255,255,255,.55) | secondaryLabelColor |
| 3차 글자·placeholder | rgba(0,0,0,.26) | rgba(255,255,255,.25) | tertiaryLabelColor |
| 구분선 | rgba(0,0,0,.1) | rgba(255,255,255,.1) | separatorColor |
| 창 배경 | #ececec | #323232 | windowBackgroundColor |
| 콘텐츠 배경 | #ffffff | #1e1e1e | controlBackgroundColor |
| 선택 행 | rgb(0,99,225) | rgb(0,88,208) | selectedContentBackgroundColor |
| 비활성 창의 선택 행 | #dcdcdc | #464646 | unemphasizedSelectedContentBackgroundColor |
| 강조색(파랑) | #007aff | #0a84ff | systemBlue / controlAccentColor |
| 링크 | rgb(0,104,218) | rgb(65,156,255) | linkColor |
| 빨강 | #ff3b30 | #ff453a | systemRed |
| 주황 | #ff9500 | #ff9f0a | systemOrange |
| 초록 | #28cd41 | #32d74b | systemGreen |

- 표의 값은 비공식 실측값(gist)이다. 최신 HIG 표(2025~)는 systemBlue를 라이트 rgb(0,136,255), 다크 rgb(0,145,255)로 적고 있다.
- 색은 드물게 쓴다. 강조색은 주 동작과 선택 상태에만, 빨강·주황·초록은 상태(오류·경고·완료)에만 쓴다.
- 대비는 4.5:1 이상으로 한다. 작은 글자는 7:1을 목표로 한다.

### Lean 강조색: 블루 (2026-11-26 결정)

강조색은 로고 질감 이미지와 같은 **파란 계열**이다. 진한 파랑에서 하늘색으로 이어지고, 분홍은 아주 옅은 끝점으로만 쓴다. (같은 날 인스타그램 색조를 써 봤으나 사용자가 별로라고 해서 바꿨다.) 구조와 절제된 느낌은 macOS 그대로 둔다.

| 이름 | 값 | 쓰는 곳 |
|---|---|---|
| 진한 파랑 | #1f5fb5 | 다크 모드 그라데이션 시작 (흰 글자 대비 6.3) |
| 파랑 | #2468c0 | 다크 모드 그라데이션 중간 |
| 중간 파랑 | #2a72cc | 다크 모드 그라데이션 끝 (흰 글자 대비 4.8) |
| 강조 글자(라이트) | #2a74c9 | 라이트 모드 강조 글자 (흰 배경 대비 4.7) |
| 하늘색 | #6bbbf8 | 다크 모드 강조 글자 (#1e1e1e 대비 8.0), 라이트 모드 기본 버튼, 검색어 강조(반투명) |
| 옅은 하늘 채움 | #a8d5f8 → #8ec9f7 | 라이트 모드 선택 행 (남색 글자 대비 6.4 이상) |
| 아주 옅은 하늘 | #d6ebfc → #c4e2fb | 라이트 모드 캐릭터 말풍선 (남색 글자 대비 8.4 이상) |
| 남색 | #0d3a6e | 라이트 모드에서 하늘색 채움 위의 글자 |
| 옅은 하늘 | #a2d0ef | 진행 막대 같은 장식에만 |
| 옅은 분홍 | #f2c4c4 | 진행 막대 맨 끝의 아주 약한 포인트만. 글자나 상태에 쓰지 않음 |

- **라이트 모드**: 진한 파랑 채움은 너무 무겁다는 피드백(2026-11-26)에 따라, 선택 행·기본 버튼·캐릭터 말풍선은 하늘색 채움에 남색 글자를 쓴다.
- **다크 모드**: 같은 자리에 `진한 파랑 → 파랑 → 중간 파랑` 그라데이션(135°)에 흰 글자를 쓴다.
- 진행 막대는 하늘색에서 옅은 분홍으로 이어지는 그라데이션이다. 다크 모드에서는 진한 파랑에서 시작한다. 상태 색(완료 초록, 오류 빨강, 경고 주황)은 시스템 색을 그대로 둔다.

## 4. 글꼴

> **Lean 결정 (2026-11-26)**: 기본 글꼴은 seori.info와 같은 **온글잎 콘콘체**로 한다. 아래 시스템 글꼴 스택은 그 뒤의 대체 글꼴로 둔다.
> 손글씨체라서 본문은 15px 정도로 키운다. 파일은 `assets/fonts/onglyph-corncorn.woff2` (배포 허락 기록: `assets/fonts/README.md`).

- 시스템 글꼴 스택: `-apple-system, BlinkMacSystemFont, "SF Pro Text", "Apple SD Gothic Neo", "Helvetica Neue", sans-serif`. 고정폭이 필요하면 `ui-monospace, "SF Mono", Menlo`.
- macOS 기본 크기는 **13pt**이고 최소는 10pt다. Dynamic Type은 없다.

| 스타일 | 굵기 | 크기/행간(pt) |
|---|---|---|
| Large Title | Regular | 26/32 |
| Title 1 | Regular | 22/26 |
| Title 2 | Regular | 17/22 |
| Title 3 | Regular | 15/20 |
| Headline | Bold | 13/16 |
| Body | Regular | 13/16 |
| Callout | Regular | 12/15 |
| Subheadline | Regular | 11/14 |
| Footnote / Caption | Regular | 10/13 |

- Ultralight·Thin·Light 굵기는 쓰지 않는다.
- 위계는 크기보다 **글자색(본문·보조·3차)**으로 만든다.

## 5. 머티리얼·다크 모드

- 사이드바·툴바처럼 탐색과 컨트롤을 담는 층은 반투명 머티리얼(`backdrop-filter: blur(20px)` + 반투명 배경)로 만든다. 콘텐츠 층에는 쓰지 않는다.
- 다크 모드는 `prefers-color-scheme`를 따른다. 앱 안에 별도 테마 스위치를 만들지 않는다.
- `color-scheme: light dark`를 선언해서 스크롤바와 폼 컨트롤도 시스템을 따르게 한다.

## 6. 컨트롤 모양 (웹 근사)

- **푸시 버튼**:
  - 높이 24px, 모서리 6px, 0.5px 테두리에 아주 옅은 그림자를 준다.
  - 기본 버튼은 강조색 배경에 흰 글자로 하고, 창마다 하나만 둔다.
- **아이콘 버튼**: 배경 없이 두고, 마우스를 올리면 옅은 회색을 채운다. 아이콘은 SF Symbols처럼 1.5px 선 아이콘을 쓴다.
- **세그먼트 컨트롤**: 회색 트랙 위에 선택한 칸만 흰 바탕과 그림자로 띄운다. 필터나 보기 전환에 쓴다.
- **팝업 버튼(select)**: 오른쪽에 위아래 화살표(⌃⌄)를 단다.
- **검색 필드**: 회색으로 채우고 모서리를 둥글게 하고, 앞에 돋보기 아이콘을 둔다.
- **공개 삼각형(disclosure)**: 참고 정보는 접어 둔다. 펼침 상태는 기억한다.
- **시트**: 창 위쪽에서 내려오는 모달로 만들고, 오른쪽 아래에 "완료" 버튼을 둔다. Esc로 닫는다.

## 7. "AI slop"처럼 보이지 않게 하기 체크리스트

- [ ] 굵은 색 카드, 큰 안내 박스, 그라데이션을 쓰지 않는다. 안내는 보조 글자색 한두 줄로 한다.
- [ ] 이모지를 아이콘으로 쓰지 않는다. 선 아이콘을 쓴다.
- [ ] 둥근 배지를 남발하지 않는다. 상태는 체크 표시나 점 하나로 보여 준다.
- [ ] 모든 것에 테두리를 두르지 않는다. 묶음은 그룹 상자 하나와 칸 사이 가는 선으로 만든다.
- [ ] 버튼 문구는 짧은 동사로 쓴다("저장", "검토 완료"). 화살표나 이모지를 붙이지 않는다.
- [ ] 강조색은 선택 상태와 기본 동작에만 쓴다.
- [ ] 영어 내부 용어(필드명 등)는 화면에 드러내지 않는다.
- [ ] 로고는 툴바 왼쪽(사이드바 위)에 작게 둔다(`assets/brand/lean-logo.png`, 높이 22px).
