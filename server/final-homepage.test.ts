import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const finalHtmlPath = resolve(
  process.cwd(),
  "client/public/COIN_LOTTO_FINAL_v5_20260831_124305_Manus_AI_Han_Jin.html",
);
const homeComponentPath = resolve(process.cwd(), "client/src/pages/Home.tsx");

describe("COIN LOTTO v5 homepage preview", () => {
  it("preserves the supplied standalone HTML as a non-empty public file", () => {
    const html = readFileSync(finalHtmlPath, "utf8");
    const stats = statSync(finalHtmlPath);

    expect(stats.size).toBeGreaterThan(300_000);
    expect(html).toContain("<title>COIN LOTTO v3</title>");
    expect(html).toContain("COIN LOTTO");
    expect(html).toContain("function filterByCoin");
    expect(html.trimEnd()).toMatch(/<\/body>\s*<\/html>$/);
  });

  it("embeds the dated author-labelled file in the root preview", () => {
    const home = readFileSync(homeComponentPath, "utf8");

    expect(home).toContain(
      "/COIN_LOTTO_FINAL_v5_20260831_124305_Manus_AI_Han_Jin.html",
    );
    expect(home).toContain("COIN LOTTO 최종 v5 초기화면 미리보기");
    expect(home).toContain("allow=\"clipboard-write\"");
  });

  it("moves only the standalone HTML navigation to the mobile bottom safely", () => {
    const html = readFileSync(finalHtmlPath, "utf8");
    const home = readFileSync(homeComponentPath, "utf8");

    expect(html).toContain("@media (max-width: 768px)");
    expect(html).toContain(".top-tabs {");
    expect(html).toContain("position: fixed;");
    expect(html).toContain("bottom: 0;");
    expect(html).toContain("padding-bottom: calc(88px + env(safe-area-inset-bottom, 0px))");
    expect(html).toContain("bottom: calc(82px + env(safe-area-inset-bottom, 0px))");
    expect(home).toContain("bottom-[calc(88px+env(safe-area-inset-bottom,0px))]");
    expect(home).toContain("sm:bottom-3");
    expect(html).toContain("transition:color .3s ease,background-color .3s ease");
    expect(html).toContain(".top-tab.on .tab-ico {");
    expect(html).toContain("filter: drop-shadow(0 0 7px rgba(255, 215, 0, .8));");
    expect(html).toContain(".top-tab.on .tab-txt {");
    expect(html).toContain("text-shadow: 0 0 9px rgba(255, 215, 0, .58);");
    expect(html).toContain("transform: translateY(1px) scale(.96);");
  });
});
