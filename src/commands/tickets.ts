import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { installStageSkillsAnnounced } from "../stage/stageSkills.js";
import { runStandaloneStage } from "./standaloneStage.js";
import { ticketsFileName } from "../specification/specFileNames.js";
import { projectTracker, type Tracker } from "../tracker/tracker.js";
import type { ComplexityTier } from "../routing/router.js";

interface TicketProposalSection {
  title: string;
  bodyLines: string[];
  parentReference?: string;
  relatesReferences: string[];
  createdReference?: string;
  sectionEndLineIndex: number;
}

export function parseTicketsDocument(documentText: string): TicketProposalSection[] {
  const documentLines = documentText.split("\n");
  const sections: TicketProposalSection[] = [];
  let currentSection: TicketProposalSection | undefined;

  for (let lineIndex = 0; lineIndex < documentLines.length; lineIndex += 1) {
    const line = documentLines[lineIndex];
    const sectionHeader = /^##\s*TICKET:\s*(.+)$/.exec(line);
    if (sectionHeader) {
      currentSection = {
        title: sectionHeader[1].trim(),
        bodyLines: [],
        relatesReferences: [],
        sectionEndLineIndex: lineIndex,
      };
      sections.push(currentSection);
      continue;
    }
    if (!currentSection) continue;
    currentSection.sectionEndLineIndex = lineIndex;
    const parentLine = /^PARENT:\s*(.+)$/.exec(line);
    const relatesLine = /^RELATES:\s*(.+)$/.exec(line);
    const createdLine = /^CREATED:\s*(.+)$/.exec(line);
    if (parentLine) currentSection.parentReference = parentLine[1].trim();
    else if (relatesLine) {
      currentSection.relatesReferences.push(...relatesLine[1].split(",").map((reference) => reference.trim()));
    } else if (createdLine) currentSection.createdReference = createdLine[1].trim();
    else currentSection.bodyLines.push(line);
  }
  return sections;
}

function normalizedTitle(title: string): string {
  return title.trim().toLowerCase();
}

export function publishTicketBreakdown(repositoryDirectory: string, documentPathArgument: string, injectedTracker?: Tracker): void {
  const documentPath = isAbsolute(documentPathArgument)
    ? documentPathArgument
    : resolve(repositoryDirectory, documentPathArgument);
  const ticketsFilePath = join(dirname(documentPath), ticketsFileName);
  if (!existsSync(ticketsFilePath)) {
    throw new Error(
      `no proposal found at ${ticketsFilePath} — run devpipe tickets ${documentPathArgument} first, ` +
        `read the result, then --post`,
    );
  }
  const tracker = injectedTracker ?? projectTracker(repositoryDirectory);
  const ticketsDocument = readFileSync(ticketsFilePath, "utf8");
  const documentLines = ticketsDocument.split("\n");
  const sections = parseTicketsDocument(ticketsDocument);
  if (sections.length === 0) throw new Error(`no '## TICKET:' sections found in ${ticketsFilePath}`);

  // PARENT:/RELATES: lines reference other tickets by section title, since
  // real refs don't exist until creation. The map is pre-seeded from CREATED:
  // lines so a re-post resolves links against tickets published in an
  // earlier invocation, then grows as this pass creates more — which is why
  // sections must be ordered parents before children.
  const createdReferenceByTitle = new Map<string, string>();
  for (const section of sections) {
    if (section.createdReference) {
      createdReferenceByTitle.set(normalizedTitle(section.title), section.createdReference.split(" ")[0]);
    }
  }
  const resolveReference = (reference: string): string =>
    createdReferenceByTitle.get(normalizedTitle(reference)) ?? reference;

  const createdLineInsertions: Array<{ afterLineIndex: number; createdLine: string }> = [];
  let createdCount = 0;
  let skippedCount = 0;
  for (const section of sections) {
    if (section.createdReference) {
      skippedCount += 1;
      continue;
    }
    const referenceLines: string[] = [];
    if (section.parentReference) referenceLines.push(`Parent: ${resolveReference(section.parentReference)}`);
    if (section.relatesReferences.length > 0) {
      referenceLines.push(`Relates: ${section.relatesReferences.map(resolveReference).join(", ")}`);
    }
    const ticketBody =
      section.bodyLines.join("\n").trim() + (referenceLines.length > 0 ? `\n\n${referenceLines.join("\n")}` : "");

    const createdTicket = tracker.createTicket(section.title, ticketBody);
    createdCount += 1;
    createdReferenceByTitle.set(normalizedTitle(section.title), createdTicket.ticketReference);
    console.log(`ticket created: ${createdTicket.ticketReference} ${createdTicket.url} — ${section.title}`);

    for (const linkReference of [section.parentReference, ...section.relatesReferences].filter(
      (reference): reference is string => reference !== undefined,
    )) {
      try {
        tracker.linkTickets(createdTicket.ticketReference, resolveReference(linkReference));
      } catch {
        console.log(`ticket: could not link ${createdTicket.ticketReference} to ${linkReference} — continuing`);
      }
    }
    createdLineInsertions.push({
      afterLineIndex: section.sectionEndLineIndex,
      createdLine: `CREATED: ${createdTicket.ticketReference} ${createdTicket.url}`,
    });
  }

  // Insert bottom-up so earlier insertions don't shift the line indices of
  // the ones still pending.
  for (const insertion of [...createdLineInsertions].sort((a, b) => b.afterLineIndex - a.afterLineIndex)) {
    documentLines.splice(insertion.afterLineIndex + 1, 0, insertion.createdLine);
  }
  writeFileSync(ticketsFilePath, documentLines.join("\n"));
  console.log(
    `tickets: ${createdCount} created, ${skippedCount} already created (skipped) — references recorded in ${ticketsFilePath}`,
  );
}

export async function runTicketBreakdown(
  repositoryDirectory: string,
  documentPathArgument: string,
): Promise<void> {
  existingDocumentPath(repositoryDirectory, documentPathArgument);
  // Fails here, before any model is paid, when no tracker can be told.
  projectTracker(repositoryDirectory);
  await proposeTicketBreakdown(repositoryDirectory, documentPathArgument);
}

function existingDocumentPath(repositoryDirectory: string, documentPathArgument: string): string {
  const documentPath = isAbsolute(documentPathArgument)
    ? documentPathArgument
    : resolve(repositoryDirectory, documentPathArgument);
  if (!existsSync(documentPath)) throw new Error(`document not found: ${documentPath}`);
  return documentPath;
}

export interface TicketProposalOptions {
  // Both set only by the eval harness: a fixed tier with no router call, and a headless
  // session whatever the terminal.
  pinnedComplexityTier?: ComplexityTier;
  interactiveEnabled?: boolean;
}

// The tickets stage alone: it writes the proposal file and never reads the tracker, so it
// runs in a repository that has none.
export async function proposeTicketBreakdown(
  repositoryDirectory: string,
  documentPathArgument: string,
  { pinnedComplexityTier, interactiveEnabled = true }: TicketProposalOptions = {},
): Promise<void> {
  const documentPath = existingDocumentPath(repositoryDirectory, documentPathArgument);
  const documentDirectory = dirname(documentPath);
  const documentText = readFileSync(documentPath, "utf8");

  installStageSkillsAnnounced(repositoryDirectory);
  await runStandaloneStage({
    stageName: "tickets",
    repositoryDirectory,
    workingFolder: documentDirectory,
    executionDirectory: repositoryDirectory,
    routerTaskText: `Break a document down into tracker tickets: ${basename(documentPath)}\n${documentText.slice(0, 2000)}`,
    runLogTaskDescription: `ticket breakdown: ${documentPath}`,
    conversationalOnTerminal: interactiveEnabled,
    pinnedComplexityTier,
    buildPrompt: (ticketsStageDefinition, runInteractively) =>
      runInteractively
        ? ticketsStageDefinition.buildInteractivePrompt!(documentDirectory, documentPath)
        : ticketsStageDefinition.buildPrompt(documentDirectory, documentPath),
    reportOutcome: () => {
      const ticketsFilePath = join(documentDirectory, ticketsFileName);
      const proposedSections = existsSync(ticketsFilePath)
        ? parseTicketsDocument(readFileSync(ticketsFilePath, "utf8"))
        : [];
      console.log(`\nProposal written to ${ticketsFilePath} (${proposedSections.length} tickets)`);
      console.log(`Read (and edit) it, then create the tickets with:\n  devpipe tickets ${documentPathArgument} --post`);
      return `tickets: proposed ${proposedSections.length}`;
    },
  });
}
