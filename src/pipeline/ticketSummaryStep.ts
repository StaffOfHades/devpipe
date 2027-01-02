import { UsageLimitReachedError } from "../agent/claudeCli.js";
import { letPendingSignalArrive, rethrowRunInterruption } from "../platform/runInterruption.js";
import {
  type askTicketSummary as askTicketSummaryModel,
  ticketSummaryModelIdentifier,
  ticketSummaryPercentLimit,
  ticketSummaryPrompt,
  ticketSummaryRatio,
  ticketSummaryStepName,
  ticketSummaryWithinLimit,
} from "../routing/ticketSummary.js";
import type { RunLogTicketContext } from "../run/runLog.js";
import { ticketSummaryFileName } from "../specification/specFileNames.js";
import { writeSpecFile } from "../specification/specRepository.js";
import type { StageRunResult } from "../stage/stageSession.js";

interface TicketSummaryStepInput {
  issueMarkdown: string;
  issueExtrasMarkdown: string | undefined;
  specDirectory: string;
  executionDirectory: string;
}

interface TicketSummaryHalt {
  haltReason: string;
  detailLines: string[];
}

const percentText = (ratio: number): string => `${(ratio * 100).toFixed(1)}%`;

// One model call over issue.md and issue-extras.md as written. A failed summary costs the run
// nothing but the summary: one line, no file, routing on issue.md (AC3). Only an interrupt and a
// usage limit escape, to the run's own catch; only an over-long summary halts here (AC4d).
export async function runTicketSummaryStep(
  stepInput: TicketSummaryStepInput,
  askTicketSummary: typeof askTicketSummaryModel,
  ticketContextLog: RunLogTicketContext,
  stageResults: StageRunResult[],
): Promise<TicketSummaryHalt | undefined> {
  const { issueMarkdown, issueExtrasMarkdown, specDirectory, executionDirectory } = stepInput;
  const inputCharacterCount = issueMarkdown.length + (issueExtrasMarkdown?.length ?? 0);
  const summaryStageEntry = (costUsd: number, durationMs: number): StageRunResult => ({
    stageName: ticketSummaryStepName,
    modelIdentifier: ticketSummaryModelIdentifier,
    interactive: false,
    costUsd,
    durationMs,
    numTurns: 1,
    resultText: "",
  });
  const continueWithoutSummary = (failureReason: string): undefined => {
    ticketContextLog.summaryOutcome = "failed";
    console.log(`${ticketSummaryStepName}: ${failureReason} — continuing with issue.md alone`);
    return undefined;
  };
  // A signal listener can write the run-log line while the call is still pending, so the
  // outcome reads "interrupted" until a branch below learns otherwise (AC3b).
  ticketContextLog.summaryOutcome = "interrupted";
  const summaryStartTime = Date.now();
  let summaryAnswer: Awaited<ReturnType<typeof askTicketSummaryModel>>;
  try {
    summaryAnswer = await askTicketSummary(ticketSummaryPrompt(issueMarkdown, issueExtrasMarkdown), executionDirectory);
  } catch (summaryError) {
    rethrowRunInterruption(summaryError, ticketSummaryStepName);
    if (summaryError instanceof UsageLimitReachedError) {
      ticketContextLog.summaryOutcome = "usage-limit";
      throw summaryError;
    }
    // Ctrl+C kills the query() child too, and its death can surface here before the signal
    // listener runs; letting a pending signal arrive first keeps an interrupt from reading
    // as a failed summary the run continues past (AC3b).
    await letPendingSignalArrive();
    stageResults.push(summaryStageEntry(0, Date.now() - summaryStartTime));
    const errorMessage = summaryError instanceof Error ? summaryError.message : String(summaryError);
    return continueWithoutSummary(`call failed (${errorMessage.split("\n")[0]})`);
  }
  stageResults.push({
    ...summaryStageEntry(summaryAnswer.costUsd, summaryAnswer.durationMs),
    endedEarlySubtype: summaryAnswer.endedEarlySubtype,
    tokenUsage: summaryAnswer.tokenUsage,
  });
  if (summaryAnswer.endedEarlySubtype !== undefined) {
    return continueWithoutSummary(`ended early (${summaryAnswer.endedEarlySubtype})`);
  }
  if (summaryAnswer.summaryText.trim() === "") return continueWithoutSummary("empty summary");

  writeSpecFile(specDirectory, ticketSummaryFileName, summaryAnswer.summaryText);
  const summaryRatio = ticketSummaryRatio(summaryAnswer.summaryText, inputCharacterCount);
  ticketContextLog.summaryRatio = summaryRatio;
  if (!ticketSummaryWithinLimit(summaryAnswer.summaryText, inputCharacterCount)) {
    ticketContextLog.summaryOutcome = "over-limit";
    return {
      haltReason:
        `${ticketSummaryFileName} is ${percentText(summaryRatio)} of issue.md and issue-extras.md — ` +
        `over the ${ticketSummaryPercentLimit}% limit`,
      detailLines: [
        `Please trim ${ticketSummaryFileName} to what is important, then resume. The trim is committed as a ` +
          "human edit, and the resume neither resummarizes nor re-checks the limit.",
      ],
    };
  }
  ticketContextLog.summaryOutcome = "written";
  console.log(
    `${ticketSummaryStepName}: ${ticketSummaryFileName} written — ${percentText(summaryRatio)} of issue.md and ` +
      `issue-extras.md ($${summaryAnswer.costUsd.toFixed(4)}, ${(summaryAnswer.durationMs / 1000).toFixed(0)}s)`,
  );
  return undefined;
}
