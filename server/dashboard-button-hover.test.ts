import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const pagesRoot = resolve(process.cwd(), "client/src/pages");

function readPage(fileName: string) {
  return readFileSync(resolve(pagesRoot, fileName), "utf8");
}

describe("dashboard button hover brightness", () => {
  it("applies the 10% hover brightness lift to MyPage controls", () => {
    const source = readPage("MyPage.tsx");

    expect(source.match(/hover:brightness-110/g)).toHaveLength(4);
  });

  it("applies the 10% hover brightness lift to every admin surface control", () => {
    const expectedCounts: Record<string, number> = {
      "AdminDashboard.tsx": 8,
      "AdminDashboardWithTabs.tsx": 2,
      "AdminDashboardWithStats.tsx": 3,
      "PaymentStatistics.tsx": 3,
      "PaymentStatisticsWithRealtime.tsx": 9,
    };

    for (const [fileName, expectedCount] of Object.entries(expectedCounts)) {
      const source = readPage(fileName);
      expect(source.match(/hover:brightness-110/g), fileName).toHaveLength(
        expectedCount,
      );
    }
  });
});
