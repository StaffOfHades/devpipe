import type { Options, SDKMessage, SDKRateLimitInfo } from "@anthropic-ai/claude-agent-sdk";

// query() spawns the Claude Code CLI; by default the copy bundled with the SDK
// package. Pointing it at the installed binary keeps one CLI version and one
// login (subscription OAuth or API key) shared with interactive `claude` use.
export function claudeExecutableOptions(): Pick<Options, "pathToClaudeCodeExecutable"> {
  const claudeBinaryPath = process.env.DEVPIPE_CLAUDE_BINARY;
  return claudeBinaryPath ? { pathToClaudeCodeExecutable: claudeBinaryPath } : {};
}

export class UsageLimitReachedError extends Error {
  constructor(
    readonly stageName: string,
    readonly modelIdentifier: string,
    readonly rateLimitInfo: SDKRateLimitInfo | undefined,
    readonly partialCostUsd: number,
  ) {
    super(`usage limit reached during ${stageName}${describeUsageLimit(rateLimitInfo)}`);
    this.name = "UsageLimitReachedError";
  }
}

function describeUsageLimit(rateLimitInfo: SDKRateLimitInfo | undefined): string {
  if (!rateLimitInfo) return "";
  const limitDescription = rateLimitInfo.rateLimitType ? ` (${rateLimitInfo.rateLimitType} limit)` : "";
  if (rateLimitInfo.resetsAt === undefined) return limitDescription;
  // resetsAt arrives as epoch seconds; tolerate milliseconds in case that changes.
  const resetsAtMilliseconds = rateLimitInfo.resetsAt < 1e12 ? rateLimitInfo.resetsAt * 1000 : rateLimitInfo.resetsAt;
  return `${limitDescription} — resets ${new Date(resetsAtMilliseconds).toLocaleString()}`;
}

// A rejected rate_limit_event alone is not a failure: with extra usage enabled
// the session continues on overage. The limit counts as hit only when a request
// actually fails on it — the CLI's synthetic assistant error after its own
// retries, or an errored result while the latest plan status is rejected.
export class UsageLimitWatcher {
  private latestRateLimitInfo: SDKRateLimitInfo | undefined;
  private rateLimitFailureObserved = false;

  observe(message: SDKMessage): void {
    if (message.type === "rate_limit_event") this.latestRateLimitInfo = message.rate_limit_info;
    if (message.type === "assistant" && message.error === "rate_limit") this.rateLimitFailureObserved = true;
    if (message.type === "result" && message.is_error && this.latestRateLimitInfo?.status === "rejected") {
      this.rateLimitFailureObserved = true;
    }
  }

  get limitReached(): boolean {
    return this.rateLimitFailureObserved;
  }

  limitError(stageName: string, modelIdentifier: string, partialCostUsd: number): UsageLimitReachedError {
    return new UsageLimitReachedError(stageName, modelIdentifier, this.latestRateLimitInfo, partialCostUsd);
  }
}
