import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { isAbsolute, relative } from "node:path";
import { formatSpecFormatFinding, type ReviewMapFindings, type SpecFormatFinding } from "./specFormat.js";

const ansiCodes = {
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  red: "\x1b[31m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  blue: "\x1b[34m",
  magenta: "\x1b[35m",
  cyan: "\x1b[36m",
} as const;
const ansiReset = "\x1b[0m";
const clearCurrentLine = "\r\x1b[2K";

export type TerminalStyle = keyof typeof ansiCodes;

export function colorEnabled(
  environment: NodeJS.ProcessEnv = process.env,
  outputStream: { isTTY?: boolean } = process.stdout,
): boolean {
  if (environment.NO_COLOR) return false;
  if (environment.FORCE_COLOR !== undefined) return environment.FORCE_COLOR !== "0";
  return outputStream.isTTY === true && environment.TERM !== "dumb";
}

export function createPainter(enabled: boolean) {
  return (text: string, ...styles: TerminalStyle[]): string =>
    enabled && styles.length > 0 ? `${styles.map((style) => ansiCodes[style]).join("")}${text}${ansiReset}` : text;
}

// Color carries meaning: blue is the agent, green is the human, yellow is a gate or
// warning, red is a failure, cyan frames the pipeline's own structure.
export const paint = createPainter(colorEnabled());

export function formatDuration(durationMs: number): string {
  const totalSeconds = Math.floor(durationMs / 1000);
  const seconds = totalSeconds % 60;
  const minutes = Math.floor(totalSeconds / 60) % 60;
  const hours = Math.floor(totalSeconds / 3600);
  if (hours > 0) return `${hours}h${String(minutes).padStart(2, "0")}m`;
  if (minutes > 0) return `${minutes}m${String(seconds).padStart(2, "0")}s`;
  return `${seconds}s`;
}

export function truncate(text: string, maximumLength: number): string {
  if (maximumLength <= 1) return text.slice(0, Math.max(0, maximumLength));
  return text.length <= maximumLength ? text : `${text.slice(0, maximumLength - 1)}…`;
}

// One cell per pipeline node: finished nodes full, the running node shaded.
export function renderProgressBar(currentIndex: number, totalNodes: number): string {
  return Array.from({ length: totalNodes }, (_, nodeIndex) =>
    nodeIndex < currentIndex ? "█" : nodeIndex === currentIndex ? "▓" : "░",
  ).join("");
}

export interface StagePosition {
  currentIndex: number;
  totalNodes: number;
}

export type StageParticipants = "ai" | "ai+human" | "code";

export function formatStageBanner(
  stageName: string,
  modelIdentifier: string,
  stageParticipants: StageParticipants,
  stagePosition?: StagePosition,
): string {
  const progressSegment = stagePosition
    ? `${paint(`[${renderProgressBar(stagePosition.currentIndex, stagePosition.totalNodes)}]`, "cyan")} ` +
      `${paint(`${stagePosition.currentIndex + 1}/${stagePosition.totalNodes}`, "dim")} `
    : "";
  const participants =
    stageParticipants === "code"
      ? paint("code", "yellow", "bold")
      : stageParticipants === "ai+human"
        ? `${paint("AI", "blue", "bold")} + ${paint("you", "green", "bold")}`
        : paint("AI", "blue", "bold");
  return (
    `\n${paint("━━", "cyan")} ${progressSegment}${paint(stageName, "cyan", "bold")} ` +
    `${paint(`· ${modelIdentifier} ·`, "dim")} ${participants}`
  );
}

export function formatStageDone(
  stageName: string,
  costUsd: number,
  numTurns: number,
  durationMs: number,
): string {
  return (
    `${paint("✓", "green", "bold")} ${paint(stageName, "green")} ` +
    paint(`$${costUsd.toFixed(4)} · ${numTurns} turns · ${formatDuration(durationMs)}`, "dim")
  );
}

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

// Print-only, beside the format line: names what the human would otherwise read blind.
export function formatReviewMapReport(reviewMapFindings: ReviewMapFindings): string {
  const reportLines: string[] = [];
  if (reviewMapFindings.missingMapFiles.length > 0) {
    reportLines.push(`review map: missing ${reviewMapFindings.missingMapFiles.join(", ")}`);
  }
  if (reviewMapFindings.unplacedPaths.length > 0) {
    reportLines.push(`review map: in no tier — ${reviewMapFindings.unplacedPaths.join(", ")}`);
  }
  if (reviewMapFindings.pathsInSeveralTiersWithoutRanges.length > 0) {
    reportLines.push(
      `review map: in more than one tier without line ranges — ${reviewMapFindings.pathsInSeveralTiersWithoutRanges.join(", ")}`,
    );
  }
  if (reportLines.length === 0) return paint("review map: complete", "dim");
  return reportLines.map((reportLine) => paint(reportLine, "yellow")).join("\n");
}

export function describeToolUse(
  toolName: string,
  toolInput: unknown,
  workingDirectory: string,
): string {
  const input = (toolInput ?? {}) as Record<string, unknown>;
  const asText = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);
  const filePath = asText(input.file_path);
  let detail: string | undefined;
  if (filePath) {
    detail = isAbsolute(filePath) ? relative(workingDirectory, filePath) || filePath : filePath;
    if (detail.startsWith("..")) detail = filePath;
  } else if (asText(input.command)) {
    detail = asText(input.command)!.split("\n")[0];
  } else {
    detail = asText(input.pattern) ?? asText(input.query) ?? asText(input.url);
  }
  return detail ? `${toolName} ${truncate(detail, 90)}` : toolName;
}

const spinnerFrames = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const spinnerIntervalMs = 100;
const nonInteractiveHeartbeatMs = 60_000;

// Live view of one running agent session: a repainted status line on a TTY (spinner,
// elapsed, turns, latest tool), a scrolling log of what the agent does, and a plain
// heartbeat line when stdout is piped so a log tail still shows life.
export class StageProgress {
  private readonly startedAt = Date.now();
  private readonly liveStatusLine = process.stdout.isTTY === true;
  // The SDK emits one assistant message per content block; a turn is one API message.
  private readonly turnMessageIds = new Set<string>();
  private toolCount = 0;
  private latestActivity = "starting";
  private timer: NodeJS.Timeout | undefined;
  private statusLineVisible = false;
  private spinnerFrameIndex = 0;
  private readonly warnedRateLimitTypes = new Set<string>();

  constructor(
    private readonly label: string,
    private readonly workingDirectory: string,
    private readonly echoAssistantText = true,
  ) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(
      () => (this.liveStatusLine ? this.renderStatusLine() : this.printHeartbeat()),
      this.liveStatusLine ? spinnerIntervalMs : nonInteractiveHeartbeatMs,
    );
    this.timer.unref();
    this.renderStatusLine();
  }

  // Stops repainting without ending the session — the human is about to type.
  pause(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.clearStatusLine();
  }

  stop(): void {
    this.pause();
  }

  print(line: string): void {
    this.clearStatusLine();
    process.stdout.write(`${line}\n`);
    this.renderStatusLine();
  }

  observe(message: SDKMessage): void {
    if (message.type === "assistant" && message.parent_tool_use_id === null) {
      this.turnMessageIds.add(message.message.id);
      for (const contentBlock of message.message.content) {
        if (contentBlock.type === "tool_use") {
          this.toolCount += 1;
          this.latestActivity = describeToolUse(contentBlock.name, contentBlock.input, this.workingDirectory);
          this.print(`  ${paint("▸", "blue")} ${paint(this.latestActivity, "dim")}`);
        } else if (contentBlock.type === "text" && this.echoAssistantText) {
          const firstLine = contentBlock.text.split("\n").find((line) => line.trim() !== "");
          if (firstLine) this.print(`  ${paint("●", "blue")} ${truncate(firstLine.trim(), 110)}`);
        }
      }
    } else if (message.type === "system" && message.subtype === "api_retry") {
      this.print(
        paint(`  ⚠ API retry ${message.attempt}/${message.max_retries} (${message.error})`, "yellow"),
      );
    } else if (message.type === "rate_limit_event" && message.rate_limit_info.status === "allowed_warning") {
      const limitType = message.rate_limit_info.rateLimitType ?? "plan";
      if (!this.warnedRateLimitTypes.has(limitType)) {
        this.warnedRateLimitTypes.add(limitType);
        const utilization = message.rate_limit_info.utilization;
        const utilizationText = utilization === undefined ? "" : ` at ${Math.round(utilization * 100)}%`;
        this.print(paint(`  ⚠ ${limitType} usage limit nearly reached${utilizationText}`, "yellow"));
      }
    }
  }

  private statusSummary(): string {
    return `${this.label} · ${formatDuration(Date.now() - this.startedAt)} · ${this.turnMessageIds.size} turns · ${this.toolCount} tools`;
  }

  private renderStatusLine(): void {
    if (!this.liveStatusLine || !this.timer) return;
    this.spinnerFrameIndex = (this.spinnerFrameIndex + 1) % spinnerFrames.length;
    const summary = this.statusSummary();
    const columns = process.stdout.columns ?? 100;
    const activityBudget = columns - summary.length - 6;
    const activity = activityBudget > 8 ? ` · ${truncate(this.latestActivity, activityBudget)}` : "";
    process.stdout.write(
      `${clearCurrentLine}${paint(spinnerFrames[this.spinnerFrameIndex], "cyan")} ${paint(summary + activity, "dim")}`,
    );
    this.statusLineVisible = true;
  }

  private clearStatusLine(): void {
    if (!this.statusLineVisible) return;
    process.stdout.write(clearCurrentLine);
    this.statusLineVisible = false;
  }

  private printHeartbeat(): void {
    process.stdout.write(`… ${this.statusSummary()} · ${this.latestActivity}\n`);
  }
}
