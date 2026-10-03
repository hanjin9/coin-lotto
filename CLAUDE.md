# CLAUDE.md — COIN LOTTO (coin-lotto)

## 0. 먼저 읽을 것 (필독 순서)
1. 한진 작업 방식 정본: @docs/HANJIN_WORKSTYLE.md
   - TSN(트레이딩) 프로젝트 기준으로 쓰였지만 소통·결정·품질·세션 의식(§0·§2·§3·§4·§7·§9·부록 A)은 모든 프로젝트 공통이다.
   - 정본 원본은 hanjin9/tsn-trading. 이 사본과 다르면 원본이 우선이다.
2. 최신 검수 보고서: `docs/AUDIT_20261004_Claude_Han_Jin.md`
3. `todo.md`(작업 목록), `TODO_AUDIT_20260831_163900_Manus_AI_Han_Jin.md`(Manus 마지막 감사)

## 1. 프로젝트 한 줄
WLD·XRP·USDT 코인으로 응모하고, 한국 동행복권 로또 6/45(토요일 20:35경 추첨) 번호로 당첨을 대조하는 앱형 반응형 웹. 고객 개인정보는 최소화하고, 관리자 모드에서 응모·입금·당첨을 관리한다.

## 2. 구조 (2026-10-04 검수 기준)
- **실제 서비스 화면 = `client/public/COIN_LOTTO_FINAL_v5_20260831_124305_Manus_AI_Han_Jin.html` 한 파일.**
  - 홈·구입·응모·마이페이지·설정·관리자(‘2026’ 더블탭/롱프레스) 전부 이 안에 있다.
  - 시세: CoinGecko 무료 API(1분 갱신, 실패 시 corsproxy.io 경유).
  - 당첨번호: 동행복권 `getLottoNumber` API(corsproxy.io 경유), 관리자가 회차 입력 → 대조.
  - 저장: 브라우저 localStorage. Firebase 실시간 DB·Alchemy 입금 감지는 코드만 있고 키가 비어 있다.
- React(`client/src`) + Express/tRPC(`server/`) + MySQL(`drizzle/`)은 Manus가 만든 뼈대다. `/`는 위 HTML을 iframe으로 띄울 뿐이고, 서버 모듈 대부분은 연결되지 않았다. 로그인은 Manus 전용 OAuth다.
- `contracts/LottoDrawing.sol`은 배포된 적 없음(hardhat 미설치).

## 3. 명령
- 설치 `pnpm install` · 타입체크 `pnpm check` · 테스트 `pnpm test` · 빌드 `pnpm build` · 실행 `node dist/index.js`(PORT=3000)
- 2026-10-04 실측: build ✅ / test 13 통과·12 건너뜀(DB 필요) / check ❌ 8개(쓰이지 않는 로그인 폼이 없는 tRPC 프로시저 호출)

## 4. 규칙
- 한국어로 소통·문서·커밋 메시지.
- 문서 파일명 관례: `제목_YYYYMMDD_HHMMSS_작성자_Han_Jin.md` (KST).
- 코인 지갑 주소·입금 확인 로직은 실제 돈과 직결된다. 바꿀 때는 한진에게 보고하고 확인받는다.
- API 키·비밀번호 값은 저장소에 절대 쓰지 않는다(위치만 기록).
