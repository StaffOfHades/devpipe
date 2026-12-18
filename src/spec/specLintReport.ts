import { formatSpecFormatFinding, type SpecFormatFinding } from "./specFormat.js";
import { paint } from "../platform/terminal.js";

// The folder is cumulative, so drift a previous stage left reprints after every later one:
// it stays one condensed line, and only what this stage wrote is spelled out.
export function formatStageLintReport(findings: SpecFormatFinding[], stageFileNames: string[]): string {
  if (findings.length === 0) return paint("format: none", "dim");
  const stageFindings = findings.filter((finding) => stageFileNames.includes(finding.fileName));
  const earlierFindings = findings.filter((finding) => !stageFileNames.includes(finding.fileName));
  const reportLines = stageFindings.map((finding) => paint(`format: ${formatSpecFormatFinding(finding)}`, "yellow"));
  if (earlierFindings.length > 0) {
    const earlierFileNames = [...new Set(earlierFindings.map((finding) => finding.fileName))];
    const findingNoun = earlierFindings.length === 1 ? "finding" : "findings";
    reportLines.push(paint(`format: ${earlierFindings.length} earlier ${findingNoun} in ${earlierFileNames.join(", ")}`, "dim"));
  }
  return reportLines.join("\n");
}
