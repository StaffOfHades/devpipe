import { basename, join } from "node:path";
import { gitOutput } from "../platform/git.js";
import type { Forge } from "../forge/forge.js";
import { publishMergeRequest, publishOutcomeMarkdown } from "./publish.js";
import { finalizeKnowledgeBundle } from "../specification/knowledgeBundle.js";
import { archiveSpecFolder, readSpecArtifact, writeSpecFile } from "../specification/specRepository.js";
import { rethrowRunInterruption } from "../platform/runInterruption.js";
import { issueFileName, mergeRequestFileName, publishRecordFileName } from "../specification/specFileNames.js";
import { publishMergeRequestTicketNote, readTrackerConfig, type RunCollaborators } from "../tracker/tracker.js";
import { runBranchName } from "../platform/worktree.js";

// The issue reference is recovered from issue.md rather than threaded through every
// caller: the manual --stages path has no other record of it.
function issueReferenceFromSpec(specDirectory: string): string | undefined {
  return /^# (?:Issue|Ticket) (\S+)/.exec(readSpecArtifact(specDirectory, issueFileName))?.[1];
}

export function formatEndOfRunMessage(archivePath: string): string {
  return (
    `next: merge without deleting the local branch, then run devpipe cleanup from the checkout — ` +
    `it refreshes the spec archive, adds cleanup.md and removes the worktree. Draft archive: ${archivePath}`
  );
}

export function formatEndOfRunMessageWithoutArchive(specDirectory: string): string {
  return (
    `next: merge without deleting the local branch, then run devpipe cleanup from the checkout — ` +
    `it archives the working specs, adds cleanup.md and removes the worktree. No draft archive: ` +
    `until then the only copy is ${specDirectory}`
  );
}

// Runs after the merge-request stage has written the summary (committed by the checkpoint
// hook) and merge-request.md: the summary's provenance frontmatter and the specs index are
// stamped by code, then push and MR creation follow — deterministic, never agent actions.
// publishArchivePath is undefined on --no-worktree runs: their spec folder is not lost to a
// worktree removal, and cleanup never acts on them.
export function publishAfterMergeRequest(
  specDirectory: string,
  executionDirectory: string,
  publishArchivePath: string | undefined,
  forge?: Forge,
): void {
  const bundleOutcome = finalizeKnowledgeBundle(
    executionDirectory,
    basename(specDirectory),
    issueReferenceFromSpec(specDirectory),
  );
  console.log(
    bundleOutcome.committed
      ? `specs: summary frontmatter stamped, specs/index.md refreshed`
      : bundleOutcome.summaryStamped || bundleOutcome.indexRefreshed
        ? `specs: summary frontmatter and index updated (not committed — check git status)`
        : `specs: summary frontmatter and index already current`,
  );
  const currentBranchName = gitOutput(executionDirectory, ["rev-parse", "--abbrev-ref", "HEAD"]);
  const publishOutcome =
    currentBranchName === "HEAD"
      ? ({ published: false, skipReason: "detached HEAD — no branch to publish" } as const)
      : publishMergeRequest(executionDirectory, currentBranchName, join(specDirectory, mergeRequestFileName), forge);
  console.log(
    !publishOutcome.published
      ? `publish: push skipped — ${publishOutcome.skipReason}`
      : publishOutcome.mergeRequestUrl
        ? `publish: pushed ${publishOutcome.branchName}; MR ${publishOutcome.mergeRequestUrl}`
        : `publish: pushed ${publishOutcome.branchName}; MR not opened — ${publishOutcome.mergeRequestSkipReason}`,
  );
  writeSpecFile(specDirectory, publishRecordFileName, publishOutcomeMarkdown(publishOutcome));
  if (publishArchivePath === undefined) return;
  // Push and MR already happened and cleanup retries the archive, so a failure here
  // warns and never halts the run.
  try {
    archiveSpecFolder(specDirectory, publishArchivePath);
  } catch (archiveError) {
    const failureReason = archiveError instanceof Error ? archiveError.message : String(archiveError);
    console.log(`archive: failed — ${failureReason}; the working specs are only at ${specDirectory}`);
    console.log(formatEndOfRunMessageWithoutArchive(specDirectory));
    return;
  }
  console.log(`archive: ${publishArchivePath}`);
  console.log(formatEndOfRunMessage(publishArchivePath));
}

export function publishOrDeferTicketNote(
  issueReference: string,
  publishTicketOverride: boolean | undefined,
  executionDirectory: string,
  specDirectory: string,
  specDirectoryName: string,
  collaborators: RunCollaborators = {},
): void {
  let publishTicketDecision = false;
  try {
    publishTicketDecision =
      publishTicketOverride ?? readTrackerConfig(executionDirectory).publishOnMergeRequest ?? false;
  } catch {}
  const manualPublishCommand = `devpipe ticket-note ${issueReference} --spec ${specDirectoryName}`;
  if (!publishTicketDecision) {
    console.log(`ticket: note not published (manual default). Publish with:\n  ${manualPublishCommand}`);
    return;
  }
  try {
    publishMergeRequestTicketNote(
      executionDirectory,
      issueReference,
      specDirectory,
      runBranchName(specDirectoryName),
      collaborators,
    );
  } catch (ticketError) {
    rethrowRunInterruption(ticketError, "ticket note");
    const failureMessage = ticketError instanceof Error ? ticketError.message : String(ticketError);
    console.log(`ticket: publish failed — ${failureMessage}\nPublish manually with:\n  ${manualPublishCommand}`);
  }
}
