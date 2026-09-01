# COIN LOTTO 휴대폰 전용 하단 네비게이션 최종 전달 증적

| 항목 | 내용 |
|---|---|
| 작업 시각 | 2026-09-01 09:16:27 (사용자 세션 기준) |
| 작성자 | Manus AI (Han Jin) |
| 변경 대상 | COIN LOTTO v5 최종 HTML 및 Home 미리보기 래퍼 |
| 기준 백업 | GitHub 선백업 커밋 `028f88e` / 내부 체크포인트 `bcb34bce` |
| 공개 스토리지 경로 | `/manus-storage/COIN_LOTTO_FINAL_v5_20260831_124305_Manus_AI_Han_Jin_e0b8d3f0.html` |

## 적용 내용

휴대폰 폭 768px 이하에서만 `.top-tabs`를 화면 하단에 고정하고, 데스크톱에서는 기존 상단 sticky 네비게이션을 유지한다. 모바일 하단 바는 `env(safe-area-inset-bottom)`을 반영하며, 각 `.view`에 하단 여백을 추가해 콘텐츠가 가려지지 않도록 했다. 화면 이동 화살표와 토스트도 하단 네비게이션 위로 이동시켰다. React Home 미리보기의 원본 HTML 링크 역시 모바일 하단 바 위에 배치해 겹침을 방지했다.

## 검증 결과

`pnpm test`, `pnpm check`, `pnpm build`를 순서대로 실행해 통과했다. 브라우저 미리보기에서 390x844 휴대폰 화면은 하단 메뉴바, 1280x720 데스크톱 화면은 상단 메뉴바로 표시되는 것을 확인했다.
