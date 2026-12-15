# COIN LOTTO 최종 인계본 — 2026-12-15

## 저장소 주소

- GitHub 저장소: https://github.com/hanjin9/coin-lotto
- 인계 경로: `handover/2026-12-15/`
- 고객 앱 예정 주소: https://lotto-7ccaf.web.app
- 관리자 앱 예정 주소: https://lotto-7ccaf.web.app/admin.html

## 보존된 파일

- `COIN_LOTTO_의뢰인_인계_20261215.zip`: 의뢰인에게 전달한 원본 ZIP
- `COIN_LOTTO_인계_20261215/`: 원본 ZIP 압축 해제본
- `CHECKSUM_SHA256.txt`: 원본 ZIP SHA-256 체크섬
- `00_먼저_읽어주세요.md`: 인계·배포·보안 안내

## 무결성

원본 ZIP SHA-256:

`6e185d80b9dc95defa9cc2c51090a6020986f212143623d7ead51ede19b1a0a2`

검증 명령:

```bash
sha256sum COIN_LOTTO_의뢰인_인계_20261215.zip
```

## 인계 상태

- [x] 최종 ZIP 보존
- [x] 압축 해제본 보존
- [x] 운영 문서 및 검증 결과 포함
- [x] 실제 비밀키 파일 미포함 여부 1차 검사
- [x] GitHub private 저장소에 저장
- [ ] 의뢰자 GitHub 계정 또는 조직으로 소유권 이전
- [ ] 의뢰자 Firebase 결제·권한 설정
- [ ] 실서비스 배포 및 운영 URL 확인

## 주의

이 커밋은 최종 인계 자료의 보존을 위한 것입니다. Firebase 비밀값, 지갑 개인키, 복구 문구, 카드정보, 계정 비밀번호는 저장소에 넣지 않습니다. 의뢰자 GitHub로 소유권을 이전할 때에는 저장소 Settings → Transfer ownership 절차를 사용하고, 이전 후 의뢰자 계정으로 접근 권한을 확인해야 합니다.
