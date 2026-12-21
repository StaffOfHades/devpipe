import { basename } from "node:path";
import { pipelineStages, stageDefinitionByName } from "../stage/stages.js";
import { formatStageBanner, paint } from "../platform/terminal.js";
import { UsageLimitReachedError } from "../agent/claudeCli.js";
import { modelForStageAtTier, requirementsRoutingStepName, type ComplexityTier } from "../routing/router.js";
import type { StageRunResult } from "../stage/stageSession.js";
import type { Forge } from "../forge/forge.js";
import { writeSpecFile } from "../specification/specRepository.js";
import { validationFileName, webResearchFileName } from "../specification/specFileNames.js";
import { type PipelineNodeName, webResearchEdgeFrom } from "./nodes.js";
import { loopBackAllowance, recordLoopBackTraversal } from "./edgeRecord.js";
import { recordedBaseCommitSha } from "./baseCommit.js";
import { stageSessionPrompt } from "./stagePrompt.js";
import { runValidationNode } from "./validation.js";
import { stageSkippedAtTier, announceTrivialTierSkip } from "./tierSkip.js";
import { nodeEntryHaltDecision, nodeExitHaltDecision, unansweredWebQuestions, webQuestionDocuments } from "./gates.js";
import { stageRunsInteractively, type StageLocation, runAgentNode } from "./agentNode.js";
import { publishAfterMergeRequest } from "./publishStep.js";
import { reviewGateBeforeVerdictEdge } from "./reviewGate.js";
import { haltPipeline, haltWithResumeCommand, resumeCommand, usageLimitHaltDetail } from "./halt.js";
import type { RunStepTracker } from "./runStart.js";
import type { RequirementsRoutingHalt } from "../routing/tierResolution.js";

export function haltManualStagesOnUsageLimit(
  usageLimitError: UsageLimitReachedError,
  onlyStages: string[],
  specDirectory: string,
  persistentResumeFlags: string,
): string {
  // The first router call is not a pipeline stage: its index is -1, so every requested stage
  // remains. The second runs after plan's gate, so plan is done and the stages after it remain.
  const haltedStageIndex =
    usageLimitError.stageName === requirementsRoutingStepName
      ? pipelineStages.findIndex((stageDefinition) => stageDefinition.stageName === "plan") + 1
      : pipelineStages.findIndex((stageDefinition) => stageDefinition.stageName === usageLimitError.stageName);
  const remainingStages = pipelineStages
    .filter((stageDefinition, stageIndex) => stageIndex >= haltedStageIndex && onlyStages.includes(stageDefinition.stageName))
    .map((stageDefinition) => stageDefinition.stageName);
  console.log(`\n${paint(`■ HALT: ${usageLimitError.message}`, "yellow", "bold")}\n${usageLimitHaltDetail}`);
  console.log(
    `\nResume with:\n  devpipe${persistentResumeFlags} ` +
      `--spec ${basename(specDirectory)} --stages ${remainingStages.join(",")}`,
  );
  return `halt: ${usageLimitError.message}`;
}

export async function runManualStageSequence(
  taskDescription: string,
  stageLocation: StageLocation,
  onlyStages: string[],
  currentComplexityTier: () => ComplexityTier,
  routeOnRequirements: (resumeFlags: string, resumeTarget: string) => Promise<RequirementsRoutingHalt | undefined>,
  interactiveEnabled: boolean,
  stageResults: StageRunResult[],
  persistentResumeFlags: string,
  publishArchivePath: string | undefined,
  runStepTracker: RunStepTracker,
  forge: Forge | undefined,
  maximumLoopBacksPerRun: number,
): Promise<string> {
  const { specDirectory, workingDirectory } = stageLocation;
  const requestedStageNames = pipelineStages
    .map((stageDefinition) => stageDefinition.stageName)
    .filter((stageName) => onlyStages.includes(stageName));
  for (const stageDefinition of pipelineStages) {
    if (!onlyStages.includes(stageDefinition.stageName)) continue;
    runStepTracker.currentStep = stageDefinition.stageName;
    const complexityTier = currentComplexityTier();
    if (stageSkippedAtTier(stageDefinition.stageName, complexityTier)) {
      announceTrivialTierSkip(stageDefinition.stageName, specDirectory);
      continue;
    }
    const nodeEntryHalt = nodeEntryHaltDecision(stageDefinition.stageName, workingDirectory, specDirectory);
    if (nodeEntryHalt) {
      return haltPipeline(nodeEntryHalt.haltReason, nodeEntryHalt.detailLines, specDirectory, nodeEntryHalt.resumeNode, persistentResumeFlags);
    }
    const runInteractively = stageRunsInteractively(stageDefinition, interactiveEnabled);
    const stageOutputHalt = await runAgentNode(
      stageDefinition.stageName as PipelineNodeName,
      modelForStageAtTier(stageDefinition.stageName, complexityTier),
      stageSessionPrompt(stageDefinition, specDirectory, taskDescription, workingDirectory, runInteractively),
      stageLocation,
      stageResults,
      runInteractively,
      {
        currentIndex: requestedStageNames.indexOf(stageDefinition.stageName),
        totalNodes: requestedStageNames.length,
      },
    );
    if (stageOutputHalt) {
      return haltPipeline(
        stageOutputHalt,
        [],
        specDirectory,
        stageDefinition.stageName as PipelineNodeName,
        persistentResumeFlags,
      );
    }

    // The NEEDS-WEB edge of the full pipeline: web-research answers, then the emitting stage
    // folds the answers in. A list that names web-research runs it as listed. Each round is a
    // traversal counted in edges.md like a full run's, so its cap holds across --stages runs;
    // validate failure and REQUEST_CHANGES below halt and record nothing.
    // The lines are read again after every round: the emitter's exit gate does not look at
    // NEEDS-WEB, so lines its retry left open would otherwise pass to the next listed stage. The
    // re-read asks the edge again, and at its allowance that is the cap halt. The traversal is
    // recorded only once both sessions of the round ended without a halt.
    const webResearchEdge = webResearchEdgeFrom(stageDefinition.stageName as PipelineNodeName);
    if (!onlyStages.includes("web-research") && stageDefinition.buildRetryPrompt && webResearchEdge) {
      const stagesFromEmitter = requestedStageNames.slice(requestedStageNames.indexOf(stageDefinition.stageName));
      const emitterResumeCommand = resumeCommand(specDirectory, persistentResumeFlags, `--stages ${stagesFromEmitter.join(",")}`);
      for (
        let needsWebQuestions = unansweredWebQuestions(stageDefinition.stageName, specDirectory);
        needsWebQuestions.length > 0;
        needsWebQuestions = unansweredWebQuestions(stageDefinition.stageName, specDirectory)
      ) {
        const webResearchLoopBack = loopBackAllowance(specDirectory, maximumLoopBacksPerRun, webResearchEdge.edgeName);
        if (!webResearchLoopBack.taken) {
          return haltWithResumeCommand(
            webResearchLoopBack.halt === "cap"
              ? `NEEDS-WEB lines remain in ${webQuestionDocuments[stageDefinition.stageName]} — ${webResearchLoopBack.haltReason}`
              : webResearchLoopBack.haltReason,
            [...webResearchLoopBack.detailLines, ...needsWebQuestions],
            specDirectory,
            emitterResumeCommand,
          );
        }
        runStepTracker.currentStep = "web-research";
        const webResearchOutputHalt =
          (await runAgentNode(
            "web-research",
            modelForStageAtTier("web-research", complexityTier),
            stageDefinitionByName("web-research").buildPrompt(specDirectory, needsWebQuestions.join("\n")),
            stageLocation,
            stageResults,
            false,
            undefined,
            webResearchLoopBack.bannerNote,
          )) ??
          (await runAgentNode(
            stageDefinition.stageName as PipelineNodeName,
            modelForStageAtTier(stageDefinition.stageName, complexityTier),
            stageDefinition.buildRetryPrompt(specDirectory, webResearchFileName),
            stageLocation,
            stageResults,
          ));
        if (webResearchOutputHalt) {
          return haltPipeline(
            webResearchOutputHalt,
            [],
            specDirectory,
            stageDefinition.stageName as PipelineNodeName,
            persistentResumeFlags,
          );
        }
        const recordedRound = recordLoopBackTraversal(specDirectory, maximumLoopBacksPerRun, webResearchEdge.edgeName, {
          triggerText: needsWebQuestions[0],
          // No implement runs in this round; the record names the model implement is routed to.
          implementModelIdentifier: modelForStageAtTier("implement", complexityTier),
        });
        if (!recordedRound.taken) {
          return haltWithResumeCommand(recordedRound.haltReason, recordedRound.detailLines, specDirectory, emitterResumeCommand);
        }
      }
    }

    const nodeExitHalt = nodeExitHaltDecision(stageDefinition.stageName, workingDirectory, specDirectory);
    if (nodeExitHalt) {
      return haltPipeline(nodeExitHalt.haltReason, nodeExitHalt.detailLines, specDirectory, nodeExitHalt.resumeNode, persistentResumeFlags);
    }
    if (stageDefinition.stageName === "plan") {
      // AC3b: a list holding plan and a later stage rates twice; plan alone rates once.
      const stagesAfterPlan = requestedStageNames.slice(requestedStageNames.indexOf("plan") + 1);
      if (stagesAfterPlan.length > 0) {
        const resumeTarget = `--stages ${stagesAfterPlan.join(",")}`;
        const requirementsHalt = await routeOnRequirements(persistentResumeFlags, resumeTarget);
        if (requirementsHalt) {
          return haltWithResumeCommand(
            requirementsHalt.haltReason,
            requirementsHalt.detailLines,
            specDirectory,
            resumeCommand(specDirectory, `${persistentResumeFlags}${requirementsHalt.extraResumeFlags}`, resumeTarget),
          );
        }
      }
    }
    // A hand-picked stage list picks stages, not gates: implement is still followed by the
    // validate code gate, and a review without a verdict never reaches merge-request.
    if (stageDefinition.stageName === "implement") {
      runStepTracker.currentStep = "validate";
      console.log(formatStageBanner("validate", "code gate", "code"));
      const validationOutcome = runValidationNode(workingDirectory, recordedBaseCommitSha(specDirectory));
      if (!validationOutcome.passed) {
        writeSpecFile(specDirectory, validationFileName, `# Validation failures\n\n${validationOutcome.failureReport}\n`);
        return haltPipeline(
          "validation failed",
          [validationOutcome.failureReport],
          specDirectory,
          "implement",
          `${persistentResumeFlags} --retry-context validation.md`,
        );
      }
    }
    if (stageDefinition.stageName === "review") {
      const reviewGate = reviewGateBeforeVerdictEdge(specDirectory, persistentResumeFlags);
      if (reviewGate.haltOutcome !== undefined) return reviewGate.haltOutcome;
      if (reviewGate.verdict === "REQUEST_CHANGES") {
        return haltPipeline(
          "review requested changes",
          [],
          specDirectory,
          "implement",
          `${persistentResumeFlags} --retry-context review.md`,
        );
      }
    }
  }
  if (onlyStages.includes("merge-request")) publishAfterMergeRequest(specDirectory, workingDirectory, publishArchivePath, forge);
  return "completed (manual stages)";
}
