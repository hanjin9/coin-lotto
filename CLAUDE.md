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

## 2-1. 실서비스 패키지 `s2s3/` (2026-12-03 — 브랜치 `claude/s2s3-server-vault-20261203`)
- 위 2장의 구조와 **별개의 독립 폴더**. 서버(Firebase Functions)·금고 컨트랙트·화면(PWA)·원클릭 배포 도구·문서 전부.
- 빌드 기준 화면 = `s2s3/client/legacy/index.base.html`(12/03 보강판, 결정 ① 확정). `client/public/…Manus…html` 은 옛 서비스 파일.
- 정산 = **소수점 지급**(결정 ②): WLD·XRP 소수 4자리, USDT 2자리, 나머지 이월. 엔진 `s2s3/server/functions/src/engine.js`.
- 배포 = `s2s3/deploy/배포값.env` 채우고 `node s2s3/deploy/deploy.js` (`--dry-run` 먼저). 남은 것은 계정·카드·지갑 값뿐.
- 시험 113건: `server/functions` 68 · `contracts` 18 · `client` 23 · `deploy` 4 — 각 폴더에서 `npm test`.
- 수신 체인(2026-12-23 결정 A+C): 수신 지갑 = 의뢰인 메타마스크 `0x…` 1개(WLD·USDT 공용) + Xaman `r…` 1개. **WLD 는 World Chain(480, 토큰 0x2cfc…3003)·Optimism 둘 다**, USDT 는 Optimism 만. World Chain 접속은 Alchemy 키로 자동(`WORLD_CHAIN=on|off`). 스마트 지갑(World App·Safe) 지갑 등록은 EIP-1271 확인. 기존 `0xf4eb…1599` 는 화영님 World App 지갑 — 수신 지갑으로 쓰지 않음.
- 다국어(2026-12-04): 한국어+20개 언어, 국가 선택→언어. 번역 층 `s2s3/client/src/cl-i18n.js`(화면 코드 무수정, 한글 정확 일치만 교체), 사전 `s2s3/client/i18n/langs/`, 문구 추가 시 `node i18n/extract.js` → `check.js`. 관리자 콘솔은 한국어.
- ⚠ 저장소 루트의 `package.json`(type: module)·`hardhat.config.ts` 가 하위 폴더 도구에 끼어든다 → `s2s3/contracts` 는 `--config` 고정, `s2s3/deploy` 는 자체 `package.json`(commonjs).
- 최신 인계: `docs/다국어_21개언어_완성_인계_20261204_163300_Claude_Han_Jin.md` (이전: `S2S3_PWA_배포준비_완성_인계_20261203_162800`)

## 3. 명령
- 설치 `pnpm install` · 타입체크 `pnpm check` · 테스트 `pnpm test` · 빌드 `pnpm build` · 실행 `node dist/index.js`(PORT=3000)
- 2026-10-04 실측: build ✅ / test 13 통과·12 건너뜀(DB 필요) / check ❌ 8개(쓰이지 않는 로그인 폼이 없는 tRPC 프로시저 호출)

## 4. 규칙
- 한국어로 소통·문서·커밋 메시지.
- 문서 파일명 관례: `제목_YYYYMMDD_HHMMSS_작성자_Han_Jin.md` (KST).
- 코인 지갑 주소·입금 확인 로직은 실제 돈과 직결된다. 바꿀 때는 한진에게 보고하고 확인받는다.
- API 키·비밀번호 값은 저장소에 절대 쓰지 않는다(위치만 기록).
