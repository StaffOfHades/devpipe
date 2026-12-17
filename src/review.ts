import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { forgeIssueMarkdown, requireProjectForge, type Forge, type ForgeMergeRequest } from "./forge.js";
import { harvestObservations } from "./observations.js";
import { installStageSkillsAnnounced } from "./stageSkills.js";
import { formatStageBanner, formatStageDone } from "./terminal.js";
import {
  resolveComplexityTier,
  reviewMapChangedPaths,
  reviewMapReport,
  reviewVerdict,
  runStage,
  type StageRunResult,
} from "./pipeline.js";
import { issueFileName, reviewFileName, reviewMapFileNames, reviewMapFiles, reviewMapHaltCondition } from "./specFormat.js";
import { modelForStageAtTier, type ComplexityTier } from "./router.js";
import { appendRunLogEntry, runLogRouting, runLogStageEntries } from "./runLog.js";
import { levelOneRouterInput, type RoutingDecision } from "./routerInput.js";
import { observationsInstruction, pipelineStages, reviewMapInstruction } from "./stages.js";
import { reviewsRootForRepository, worktreesRootForRepository } from "./worktree.js";

function gitInDirectory(directory: string, gitArguments: string[]): string {
  return execFileSync("git", gitArguments, { cwd: directory, stdio: "pipe" }).toString().trim();
}

export function parseMergeRequestNumber(mergeRequestReference: string): string {
  const urlMatch = /(?:pull|merge_requests|pull-requests)\/(\d+)/.exec(mergeRequestReference);
  if (urlMatch) return urlMatch[1];
  const bareNumber = /^#?(\d+)$/.exec(mergeRequestReference.trim());
  if (bareNumber) return bareNumber[1];
  throw new Error(`cannot parse a merge request number from: ${mergeRequestReference}`);
}

function ensureReviewWorktree(repositoryDirectory: string, forge: Forge, mergeRequest: ForgeMergeRequest): string {
  gitInDirectory(repositoryDirectory, ["fetch", "origin", forge.mergeRequestHeadFetchRef(mergeRequest)]);
  gitInDirectory(repositoryDirectory, ["fetch", "origin", mergeRequest.baseRefName]);
  const worktreePath = join(
    worktreesRootForRepository(repositoryDirectory),
    `review-mr-${mergeRequest.mergeRequestNumber}`,
  );
  if (existsSync(join(worktreePath, ".git"))) {
    gitInDirectory(worktreePath, ["checkout", "--detach", mergeRequest.headSha]);
    return worktreePath;
  }
  mkdirSync(worktreesRootForRepository(repositoryDirectory), { recursive: true });
  gitInDirectory(repositoryDirectory, ["worktree", "prune"]);
  gitInDirectory(repositoryDirectory, ["worktree", "add", "--detach", worktreePath, mergeRequest.headSha]);
  return worktreePath;
}

const linkedIssuePattern = /(?:clos(?:e|es|ed)|fix(?:es|ed)?|resolv(?:e|es|ed)|refs?|references)[:\s]+#(\d+)/gi;
const maximumLinkedIssueFetches = 3;

// Written only in the standalone review workspace, never in a spec folder.
const mergeRequestRecordFileName = "mr.md";
const reviewPostBodyFileName = "post-body.md";

function linkedIssueMarkdown(forge: Forge, mergeRequestBody: string): string | undefined {
  const issueNumbers = [...new Set([...mergeRequestBody.matchAll(linkedIssuePattern)].map((match) => match[1]))];
  const issueSections: string[] = [];
  for (const issueNumber of issueNumbers.slice(0, maximumLinkedIssueFetches)) {
    try {
      issueSections.push(forgeIssueMarkdown(forge.fetchIssue(issueNumber)));
    } catch {
      console.log(`review: linked issue #${issueNumber} referenced but not fetchable — continuing without it`);
    }
  }
  return issueSections.length > 0 ? issueSections.join("\n---\n\n") : undefined;
}

function mergeRequestMarkdown(mergeRequest: ForgeMergeRequest, diffStat: string): string {
  return (
    `# Merge request #${mergeRequest.mergeRequestNumber} — ${mergeRequest.title}\n\n` +
    `Forge: ${mergeRequest.forgeName}\nURL: ${mergeRequest.url}\nAuthor: ${mergeRequest.authorLogin}\n` +
    `Base: ${mergeRequest.baseRefName}\nHead: ${mergeRequest.headRefName} @ ${mergeRequest.headSha}\n\n` +
    `## Description\n\n${mergeRequest.body || "(no description)"}\n\n` +
    `## Diff stat (origin/${mergeRequest.baseRefName}...head)\n\n${diffStat}\n`
  );
}

export function buildStandaloneReviewPrompt(
  reviewWorkspace: string,
  baseReference: string,
  linkedIssuesPresent: boolean,
): string {
  return (
    `Read ${reviewWorkspace}/mr.md — the merge request under review` +
    (linkedIssuesPresent ? ` — and ${reviewWorkspace}/issue.md for the linked ticket(s)` : "") +
    `. This is a standalone review of an existing merge request: there are no requirements, ` +
    `solution, or implementation-notes documents, and the divergence check does not apply. ` +
    `You are in a detached worktree at the MR head; see the full change with ` +
    `git diff ${baseReference}...HEAD. Judge the change against the MR description, linked ` +
    `tickets, and this repository's conventions and docs. Never assume unstated intent — ` +
    `surface anything you cannot verify as a question in your findings. Write ` +
    `${reviewWorkspace}/review.md with findings (file:line references) and a verdict line: ` +
    `VERDICT: APPROVE or VERDICT: REQUEST_CHANGES. ${reviewMapInstruction(reviewWorkspace)} ` +
    observationsInstruction(reviewWorkspace)
  );
}

const reviewMapNotePrefix = "devpipe note: ";
const leadingReviewMapNotesPattern = new RegExp(`^(?:${reviewMapNotePrefix}.*\\r?\\n(?:\\r?\\n)?)+`);

// Standalone has no halt: the human reads review.md next anyway, so an AC8 condition opens it.
// A re-run whose reviewer edits review.md in place keeps the earlier run's note, so that one is
// dropped first: the note always describes the map as it is now, once.
export function noteReviewMapConditionInReview(reviewWorkspace: string): boolean {
  const reviewFilePath = join(reviewWorkspace, reviewFileName);
  if (!existsSync(reviewFilePath)) return false;
  const reviewDocument = readFileSync(reviewFilePath, "utf8");
  const reviewWithoutEarlierNote = reviewDocument.replace(leadingReviewMapNotesPattern, "");
  const haltCondition = reviewMapHaltCondition(reviewWorkspace);
  if (!haltCondition) {
    if (reviewWithoutEarlierNote !== reviewDocument) writeFileSync(reviewFilePath, reviewWithoutEarlierNote);
    return false;
  }
  const noteLine = `${reviewMapNotePrefix}${haltCondition.haltReason} — ${haltCondition.detailLines.join(" ")}`;
  writeFileSync(reviewFilePath, `${noteLine}\n\n${reviewWithoutEarlierNote}`);
  console.log(`review: ${noteLine}`);
  return true;
}

function reviewWorkspaceDirectory(repositoryDirectory: string, mergeRequestNumber: string): string {
  return join(reviewsRootForRepository(repositoryDirectory), `mr-${mergeRequestNumber}`);
}

export async function runStandaloneReview(
  repositoryDirectory: string,
  mergeRequestReference: string,
  injectedForge?: Forge,
): Promise<void> {
  const mergeRequestNumber = parseMergeRequestNumber(mergeRequestReference);
  const forge = injectedForge ?? requireProjectForge(repositoryDirectory);
  const mergeRequest = forge.fetchMergeRequest(mergeRequestNumber);
  console.log(
    `review: ${mergeRequest.forgeName} #${mergeRequest.mergeRequestNumber} — ${mergeRequest.title} ` +
      `(by ${mergeRequest.authorLogin})`,
  );

  const worktreePath = ensureReviewWorktree(repositoryDirectory, forge, mergeRequest);
  installStageSkillsAnnounced(worktreePath);
  const baseReference = `origin/${mergeRequest.baseRefName}`;
  const diffStat = gitInDirectory(worktreePath, ["diff", "--stat", `${baseReference}...HEAD`]);
  console.log(`review: worktree ${worktreePath} (detached at ${mergeRequest.headSha.slice(0, 8)})`);

  const reviewWorkspace = reviewWorkspaceDirectory(repositoryDirectory, mergeRequest.mergeRequestNumber);
  mkdirSync(reviewWorkspace, { recursive: true });
  writeFileSync(join(reviewWorkspace, mergeRequestRecordFileName), mergeRequestMarkdown(mergeRequest, diffStat));
  const issueMarkdown = linkedIssueMarkdown(forge, mergeRequest.body);
  if (issueMarkdown) writeFileSync(join(reviewWorkspace, issueFileName), issueMarkdown);
  // Standalone keeps no rounds, so an earlier run's map would otherwise describe this diff.
  for (const mapFileName of reviewMapFileNames) rmSync(join(reviewWorkspace, mapFileName), { force: true });

  const runStartedAt = new Date();
  const stageResults: StageRunResult[] = [];
  let reviewOutcome = "error: unknown";
  let complexityTier: ComplexityTier | undefined;
  let routingDecision: RoutingDecision | undefined;
  let stageModelIdentifier: string | undefined;
  try {
    const routerTaskText =
      `Review merge request: ${mergeRequest.title}\n${mergeRequest.body.slice(0, 2000)}\n\n` +
      `Diff stat:\n${diffStat}`;
    routingDecision = await resolveComplexityTier(
      levelOneRouterInput(routerTaskText),
      worktreePath,
      reviewWorkspace,
      stageResults,
    );
    complexityTier = routingDecision.complexityTier;

    const reviewStageDefinition = pipelineStages.find((candidate) => candidate.stageName === "review");
    if (!reviewStageDefinition) throw new Error("review stage definition missing");
    const modelIdentifier = modelForStageAtTier("review", complexityTier);
    stageModelIdentifier = modelIdentifier;
    console.log(formatStageBanner("review", `${modelIdentifier}, standalone`, "ai"));
    const stageResult = await runStage(
      reviewStageDefinition,
      modelIdentifier,
      buildStandaloneReviewPrompt(reviewWorkspace, baseReference, issueMarkdown !== undefined),
      reviewWorkspace,
      worktreePath,
      false,
    );
    stageResults.push(stageResult);
    console.log(formatStageDone("review", stageResult.costUsd, stageResult.numTurns, stageResult.durationMs));

    console.log(reviewMapReport(reviewWorkspace, () => reviewMapChangedPaths(worktreePath, `${baseReference}...HEAD`)));
    const verdict = reviewVerdict(readFileSync(join(reviewWorkspace, reviewFileName), "utf8"));
    const reviewOpensWithDevpipeNote = noteReviewMapConditionInReview(reviewWorkspace);
    reviewOutcome = `review: ${verdict}`;
    console.log(`\nVERDICT: ${verdict}`);
    console.log(`Review written to ${join(reviewWorkspace, reviewFileName)}`);
    console.log(
      `Read (and edit) it and the review-tier-*.md / review-coverage.md map beside it — --post publishes them together` +
        `${reviewOpensWithDevpipeNote ? ", the devpipe note line included unless you delete it" : ""}:\n` +
        `  devpipe review ${mergeRequest.mergeRequestNumber} --post` +
        `${verdict !== "MISSING" ? " [--formal]" : ""}`,
    );
  } catch (reviewError) {
    reviewOutcome = `error: ${reviewError instanceof Error ? reviewError.message : String(reviewError)}`;
    throw reviewError;
  } finally {
    // Same rule as a tickets run: no history in the workspace, one stage writing it.
    if (stageModelIdentifier !== undefined) {
      harvestObservations({
        workingFolder: reviewWorkspace,
        specName: basename(reviewWorkspace),
        stageName: "review",
        modelIdentifier: stageModelIdentifier,
        repositoryPath: repositoryDirectory,
        attributeWritersByCheckpointCommits: false,
      });
    }
    appendRunLogEntry({
      schemaVersion: 1,
      runId: randomUUID(),
      startedAt: runStartedAt.toISOString(),
      finishedAt: new Date().toISOString(),
      repositoryPath: repositoryDirectory,
      specDirectoryName: basename(reviewWorkspace),
      taskDescription: `standalone review: ${mergeRequest.url}`,
      complexityTier: complexityTier ?? null,
      routing: runLogRouting(routingDecision),
      resumedFromNode: null,
      manualStages: ["review"],
      outcome: reviewOutcome,
      escalations: [],
      totalCostUsd: stageResults.reduce((runningTotal, stageResult) => runningTotal + stageResult.costUsd, 0),
      stages: runLogStageEntries(stageResults),
    });
  }
}

// GitHub documents no figure; its 422 text says 65,536 characters and probes measured 262,144
// UTF-8 bytes accepted. Counting UTF-16 code units (string.length) honors the character
// reading, and at 3 bytes per unit stays under the byte limit too (specs/0024 research).
export const reviewPostBodyCapUtf16CodeUnits = 65_536;

// review.md, then each map file present under its tier heading. A review made before the map
// existed posts as it always did. The file's own leading heading gives way to the tier heading.
export function assembleReviewPostBody(reviewWorkspace: string): string {
  const bodySections = [readFileSync(join(reviewWorkspace, reviewFileName), "utf8").trimEnd()];
  for (const { fileName, title } of reviewMapFiles) {
    const mapFilePath = join(reviewWorkspace, fileName);
    if (!existsSync(mapFilePath)) continue;
    const mapFileBody = readFileSync(mapFilePath, "utf8").replace(/^# .*\n*/, "").trimEnd();
    bodySections.push(`## ${title}\n\n${mapFileBody || "(no entries)"}`);
  }
  return `${bodySections.join("\n\n")}\n`;
}

function reviewPostBodySizeText(postBody: string): string {
  return `${postBody.length} UTF-16 code units, cap is ${reviewPostBodyCapUtf16CodeUnits}`;
}

// Refused, never truncated: a dropped tier would mislead the human on where reading time goes,
// and the "read (and edit) it, then --post" step already puts the human in the loop.
export function reviewPostBodyOverCapMessage(postBody: string, postBodyPath: string): string | undefined {
  if (postBody.length <= reviewPostBodyCapUtf16CodeUnits) return undefined;
  return `review post body is ${reviewPostBodySizeText(postBody)} — trim review.md or the map files, then --post again (assembled at ${postBodyPath})`;
}

export function postStandaloneReview(
  repositoryDirectory: string,
  mergeRequestReference: string,
  formalReviewAction: boolean,
  injectedForge?: Forge,
): void {
  const mergeRequestNumber = parseMergeRequestNumber(mergeRequestReference);
  const reviewWorkspace = reviewWorkspaceDirectory(repositoryDirectory, mergeRequestNumber);
  const reviewFilePath = join(reviewWorkspace, reviewFileName);
  if (!existsSync(reviewFilePath)) {
    throw new Error(
      `no review found at ${reviewFilePath} — run devpipe review ${mergeRequestNumber} first, ` +
        `read the result, then --post`,
    );
  }
  const verdict = reviewVerdict(readFileSync(reviewFilePath, "utf8"));
  if (formalReviewAction && verdict === "MISSING") {
    throw new Error("--formal requires a VERDICT: line in review.md; none found");
  }
  const forge = injectedForge ?? requireProjectForge(repositoryDirectory);
  const postBody = assembleReviewPostBody(reviewWorkspace);
  const postBodyPath = join(reviewWorkspace, reviewPostBodyFileName);
  writeFileSync(postBodyPath, postBody);
  const overCapMessage = reviewPostBodyOverCapMessage(postBody, postBodyPath);
  if (overCapMessage) throw new Error(overCapMessage);

  const requestedAction = formalReviewAction ? (verdict === "APPROVE" ? "approve" : "request-changes") : undefined;
  let formalActionApplied: boolean;
  try {
    formalActionApplied = forge.postMergeRequestReview(mergeRequestNumber, postBody, requestedAction);
  } catch (postError) {
    // GitHub's 422 misstates the limit in both directions, so the size is named alongside it.
    const postErrorText = postError instanceof Error ? postError.message : String(postError);
    throw new Error(`review post failed (body is ${reviewPostBodySizeText(postBody)}): ${postErrorText}`);
  }
  if (!formalActionApplied) console.log(`review: ${forge.forgeName} has no ${requestedAction} action — verdict posted as a comment only`);

  console.log(
    `review: posted to ${forge.forgeName} MR #${mergeRequestNumber}` +
      `${formalActionApplied && requestedAction ? ` as formal ${verdict}` : " as comment"}`,
  );
}
