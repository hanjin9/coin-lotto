import { ExternalLink } from "lucide-react";

const FINAL_HTML_PATH = "/COIN_LOTTO_FINAL_v5_20260831_124305_Manus_AI_Han_Jin.html";

/**
 * 첨부된 COIN LOTTO v5 원본을 동일 출처 iframe으로 표시합니다.
 * 원본 HTML의 CSS, JavaScript, localStorage 기반 상호작용을 보존하면서
 * 기존 React 라우팅 및 보호 페이지는 그대로 유지합니다.
 */
export default function Home() {
  return (
    <div className="min-h-screen w-full bg-black text-white">
      <div className="sr-only" aria-live="polite">
        COIN LOTTO 최종 v5 미리보기
      </div>
      <iframe
        title="COIN LOTTO 최종 v5 초기화면 미리보기"
        src={FINAL_HTML_PATH}
        className="block h-screen min-h-[640px] w-full border-0 bg-black"
        allow="clipboard-write"
      />
      <a
        href={FINAL_HTML_PATH}
        target="_blank"
        rel="noreferrer"
        className="fixed bottom-[calc(88px+env(safe-area-inset-bottom,0px))] right-3 z-[600] inline-flex items-center gap-2 rounded-lg border border-yellow-400/50 bg-black/80 px-3 py-2 text-xs font-semibold text-yellow-300 shadow-lg backdrop-blur transition hover:bg-yellow-400/20 focus:outline-none focus:ring-2 focus:ring-yellow-300 sm:bottom-3"
      >
        원본 HTML 열기
        <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
      </a>
    </div>
  );
}
