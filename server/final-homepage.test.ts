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
});
