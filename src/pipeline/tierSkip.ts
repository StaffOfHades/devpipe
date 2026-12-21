import { existsSync } from "node:fs";
import { join } from "node:path";
import type { StageName } from "../stage/stages.js";
import { paint } from "../platform/terminal.js";
import type { ComplexityTier } from "../routing/router.js";
import { writeSpecFile } from "../specification/specRepository.js";
import { solutionFileName } from "../specification/specFileNames.js";

// Trivial runs skip the stages that pay off only on intermediate and complex work. tdd needs
// no stub: a spec folder without plan.md is exactly today's implement (AC5). The transition
// table's skip rows are built from this check, one row per node and tier it skips.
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
