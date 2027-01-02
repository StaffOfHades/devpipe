import { pipelineStages } from "../../dist/stage/stages.js";

export const promptSpecDirectory = "specs/0042-thing";
export const promptReviewWorkspace = "/home/me/.devpipe/reviews/repo-1234abcd/mr-7";
export const promptDocumentDirectory = "/home/me/docs/roadmap";

const tddPromptContext = { detectedTestFrameworks: ["node:test"] };

export const stageByName = (stageName) => pipelineStages.find((stageDefinition) => stageDefinition.stageName === stageName);

// Every prompt that asks a pipeline stage to write a working spec document (specs/0020),
// as [prompt name, prompt text].
export const specWritingPrompts = [
  ["plan buildPrompt", stageByName("plan").buildPrompt(promptSpecDirectory, "task")],
  ["plan buildRetryPrompt", stageByName("plan").buildRetryPrompt(promptSpecDirectory, "web-research.md")],
  ["plan buildInteractivePrompt", stageByName("plan").buildInteractivePrompt(promptSpecDirectory, "task")],
  ["research buildPrompt", stageByName("research").buildPrompt(promptSpecDirectory, "task")],
  ["research buildRetryPrompt", stageByName("research").buildRetryPrompt(promptSpecDirectory, "web-research.md")],
  ["web-research buildPrompt", stageByName("web-research").buildPrompt(promptSpecDirectory, "- NEEDS-WEB: x?")],
  ["solution buildPrompt", stageByName("solution").buildPrompt(promptSpecDirectory, "task")],
  ["solution buildInteractivePrompt", stageByName("solution").buildInteractivePrompt(promptSpecDirectory, "task")],
  ["tdd buildPrompt", stageByName("tdd").buildPrompt(promptSpecDirectory, "task", undefined, tddPromptContext)],
  ["tdd buildInteractivePrompt", stageByName("tdd").buildInteractivePrompt(promptSpecDirectory, "task", tddPromptContext)],
  ["implement buildPrompt", stageByName("implement").buildPrompt(promptSpecDirectory, "task")],
  ["implement buildRetryPrompt", stageByName("implement").buildRetryPrompt(promptSpecDirectory, "review.md")],
  ["review buildPrompt", stageByName("review").buildPrompt(promptSpecDirectory, "task", "0123abcd")],
];

// Every prompt an agent stage starts from, as [prompt name, working folder, prompt text]:
// the working folder is where that stage's observations.md lives. The standalone review's
// builder sits in the commands layer, so it is loaded only by a caller that asks for this list.
export async function everyAgentStagePrompt() {
  const { buildStandaloneReviewPrompt } = await import("../../dist/commands/review.js");
  const planDocumentPath = `${promptDocumentDirectory}/plan.md`;
  return [
    ...specWritingPrompts.map(([promptName, promptText]) => [promptName, promptSpecDirectory, promptText]),
    ["merge-request buildPrompt", promptSpecDirectory, stageByName("merge-request").buildPrompt(promptSpecDirectory, "task")],
    ["tickets buildPrompt", promptDocumentDirectory, stageByName("tickets").buildPrompt(promptDocumentDirectory, planDocumentPath)],
    [
      "tickets buildInteractivePrompt",
      promptDocumentDirectory,
      stageByName("tickets").buildInteractivePrompt(promptDocumentDirectory, planDocumentPath),
    ],
    ["standalone review", promptReviewWorkspace, buildStandaloneReviewPrompt(promptReviewWorkspace, "origin/main", false)],
  ];
}
