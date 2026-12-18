import { existsSync } from "node:fs";
import { join } from "node:path";
import type { StageName } from "../stages.js";
import { paint } from "../terminal.js";
import type { ComplexityTier } from "../router.js";
import { writeSpecFile } from "../specRepository.js";
import { solutionFileName } from "../specFormat.js";

// Trivial runs skip the stages that pay off only on intermediate and complex work. tdd needs
// no stub: a spec folder without plan.md is exactly today's implement (AC5).
const stagesSkippedOnTrivialTier = new Set<string>(["solution", "tdd"] satisfies StageName[]);

export function stageSkippedAtTier(stageName: string, complexityTier: ComplexityTier): boolean {
  return complexityTier === "trivial" && stagesSkippedOnTrivialTier.has(stageName);
}

export function announceTrivialTierSkip(stageName: string, specDirectory: string): void {
  if (stageName === "solution") {
    if (!existsSync(join(specDirectory, solutionFileName))) {
      writeSpecFile(specDirectory, solutionFileName, "# Solution\n\nDECIDED: solution status-quo — trivial tier auto-select\n");
    }
    console.log(`\n${paint("━━ solution", "cyan")} ${paint("skipped: trivial tier — status-quo auto-selected", "dim")}`);
    return;
  }
  console.log(`\n${paint(`━━ ${stageName}`, "cyan")} ${paint("skipped: trivial tier", "dim")}`);
}
