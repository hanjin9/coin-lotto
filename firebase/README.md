# Firebase 설정 (COIN LOTTO 중앙 응모 저장소)

모든 응모를 한곳에 모아서 관리자가 어느 기기에서든 실시간으로 보게 해 줍니다.
무료 요금제(Spark)로 충분합니다.

## 보안 규칙 요약 (`database.rules.json`)
- 일반 사용자: **새 응모를 "대기" 상태로 만들기만** 할 수 있습니다. 읽기, 수정, 삭제는 할 수 없습니다.
- 관리자(`/admins/{uid}: true`로 등록한 계정): 전체 읽기, 승인, 취소를 할 수 있습니다.
- `/admins` 목록은 앱에서 바꿀 수 없습니다. 콘솔에서만 수정할 수 있습니다.

## 설정 순서 (처음 한 번)
1. https://console.firebase.google.com 에서 프로젝트를 만듭니다. (Google Analytics는 꺼도 됩니다)
2. **Realtime Database**를 만듭니다. 위치는 asia-southeast1(싱가포르), "잠금 모드"로 시작합니다.
3. Realtime Database의 **규칙** 탭에 `database.rules.json` 내용을 붙여넣고 게시합니다.
4. **Authentication**에서 이메일/비밀번호 로그인을 사용하도록 켭니다. 그다음 사용자 추가로 관리자 계정을 만듭니다.
   - 비밀번호는 6자리 숫자 이상이면 됩니다.
   - 각 계정의 **UID**를 복사해 둡니다.
5. Realtime Database **데이터** 탭에 `admins`를 추가하고, 그 아래에 `UID: true`를 추가합니다. 관리자 수만큼 반복합니다.
6. 프로젝트 설정의 **내 앱**에서 웹 앱을 추가하면 나오는 설정값(apiKey, authDomain, databaseURL, projectId, appId)을 복사합니다.
   HTML 맨 앞의 `COINLOTTO_CONFIG.firebase`와 `adminEmails`에 넣습니다.
   - 이 값은 공개되어도 되는 값입니다.
   - 실제 보안은 위 규칙이 담당합니다.
