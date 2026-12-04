# COIN LOTTO 번역 기준 (모든 언어 공통)

## 서비스 한 줄
COIN LOTTO = 코인(WLD·XRP·USDT)으로 응모권을 사고, 한국 동행복권 로또 6/45(매주 토요일 추첨) 당첨번호로 당첨을 가리는 모바일 웹앱. 고객은 전 세계 일반인. 짧고 쉬운 앱 화면 말투로.

## 절대 규칙
1. `{0}` `{1}` … 자리표시는 **글자 그대로, 같은 개수로** 남긴다 (순서는 그 언어 어순에 맞게 바꿔도 됨). 숫자·금액·주소가 들어갈 자리다.
2. 번역문에 **한글이 한 글자도 남으면 안 된다.**
3. 이모지(🎉 ⚠️ 💰 등)·기호(· — → ✓ ✕ ║)는 그대로 둔다. 앞뒤 위치도 유지.
4. 바꾸지 않는 고유명: `COIN LOTTO`, `WLD`, `XRP`, `USDT`, `USDT.e`, `Optimism`, `XRPL`, `MetaMask`, `Xaman`, `XUMM`, `Firebase`, `Alchemy`, `QR`, `CSV`, `KST`, `PWA`, `ID`, 지갑 주소·URL.
5. 조각(문장 일부, 예: `장째`, `건 · 정산자`, `회)`)은 숫자와 이어 붙여 쓰이는 부분이다. 그 언어에서 자연스럽게 숫자 뒤/앞에 붙도록 옮긴다. 그 언어에서 필요 없는 단위·조사 조각(예: 수량 단위 `개`, `장`)은 빈 문자열 `""` 로 둬도 된다(2글자 이하 조각만).
6. 화면 버튼·탭 이름은 짧게. 원문보다 크게 길어지지 않게(가능하면 원문 뜻의 가장 짧은 표준 표현).
7. 존댓말·격식: 각 언어의 일반 앱 표준(영어 평이체, 일본어 です/ます, 독일어 Sie, 프랑스어 vous, 스페인어 tú 는 피하고 중립/usted 계열 앱 표준, 베트남어 bạn, 태국어 ค่ะ/ครับ 없이 중립).

## 용어 (뜻을 일관되게)
| 한국어 | 뜻 · 영어 기준 |
|---|---|
| 응모권 · 장 | lottery ticket / entry (1장 = 1 ticket). 코인 1개 = 응모권 1장 |
| 응모 | entry / enter (복권 응모) |
| 회차 · 제N회 | draw No. N (예: 제1253회 → Draw #1253) |
| 추첨 | draw |
| 당첨번호 · 보너스 번호 | winning numbers · bonus number |
| 1등·2등·3등·4등 | 1st prize … 4th prize |
| 당첨금 | prize (money) — 같은 코인으로 지급 |
| 재원 | prize pool |
| 이월 | carry over / rollover (다음 회차로 넘어감) |
| 청구 · 당첨금 신청 | claim (당첨자가 직접 신청해야 지급 — '청구주의') |
| 청구 기한 · 만료 | claim deadline · expired |
| 지급 · 지급 확정 | payout · payout confirmed |
| 입금 · 입금 확인 | deposit · deposit confirmed |
| 수신 지갑 · 송금 주소 | receiving wallet · deposit address |
| 지갑 등록 · 서명 | register wallet · sign (message signature) |
| 시리얼 · 응모 번호 | serial number (응모권 고유 번호 — 캡처 보관 권장) |
| 마감 | sales close / cutoff (토요일 12:00 KST) |
| 동행복권 | Dong-hang Lottery (Korea Lotto 6/45 official) |
| 증서 · 인증서 | certificate |
| 캡처 | screenshot |
| 데모 · 서버 미연결 | demo · not connected to server |
| 관리자 · 오너 · 임원 · 직원 | admin · owner · manager · staff |
| 감사로그 | audit log |
| 메타마스크 | MetaMask |

## 파일 형식
`i18n/langs/<언어코드>.json`:
```json
{ "_meta": { "lang": "en", "name": "English", "source_count": 1189 },
  "strings": { "<한국어 원문 열쇠>": "<번역문>", ... } }
```
열쇠는 `i18n/source.ko.json` 의 열쇠를 **한 글자도 바꾸지 말고** 그대로. 전부 빠짐없이.
