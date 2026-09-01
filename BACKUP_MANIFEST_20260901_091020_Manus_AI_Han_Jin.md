# Web3 Lotto 안정본 GitHub 선백업 증적

| 항목 | 내용 |
|---|---|
| 백업 시각 | 2026-09-01 09:10:20 (사용자 세션 기준) |
| 작성자 | Manus AI (Han Jin) |
| 프로젝트 | Web3 Lotto Platform / coin-lotto |
| 백업 목적 | 휴대폰 전용 하단 네비게이션 구현 전 복구 기준점 확보 |
| 내부 체크포인트 | bcb34bce |
| 대상 저장소 | https://github.com/hanjin9/coin-lotto |
| 대상 브랜치 | main |

## 포함 범위

현재 안정본의 `client`, `server`, `drizzle`, `shared`, `contracts`, `scripts`, 설정 파일, 테스트 파일, 최종 HTML 및 공개 스토리지 프록시를 포함한다. `node_modules`, 개발 로그, 빌드 산출물, Git 메타데이터는 제외한다.

## 작업 원칙

이 커밋은 휴대폰 전용 하단 네비게이션 변경 전의 선백업이다. 이후 모바일 변경 중 문제가 발생하면 내부 체크포인트 `bcb34bce` 또는 이 커밋으로 복구 기준을 확인한다.
