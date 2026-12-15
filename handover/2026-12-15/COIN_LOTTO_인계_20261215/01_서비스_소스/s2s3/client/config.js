/* ══════════════════════════════════════════════════════════════
   COIN LOTTO 화면 설정 — 여기 한 곳만 고칩니다.
   고친 뒤:  npm run build  →  dist 폴더(index.html, admin.html)를 통째로 배포

   serverMode: false → 기기 단독(데모) 화면. 입금 확인·정산·지급이 실제로 처리되지 않습니다.
   serverMode: true  → 서버 연결. 아래 firebase 값이 모두 채워져 있어야 켜집니다.
   firebase 값은 Firebase 콘솔 → 프로젝트 설정 → 내 앱 → SDK 설정 및 구성 에서 그대로 복사합니다.
   (이 값들은 공개되어도 되는 식별자입니다. 비밀번호·개인키는 여기에 절대 넣지 않습니다.)
══════════════════════════════════════════════════════════════ */
window.CL_CONFIG = {
  serverMode: false,
  firebase: {
    apiKey: 'YOUR_API_KEY',
    authDomain: 'YOUR_PROJECT.firebaseapp.com',
    projectId: 'YOUR_PROJECT',
    appId: 'YOUR_APP_ID'
  },
  region: 'asia-northeast3',   // 서버(Functions) 리전 — 바꾸지 않습니다
  chainId: 10                  // Optimism 메인넷. 테스트넷(OP Sepolia)은 11155420
};
