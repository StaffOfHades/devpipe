import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { BitbucketForge } from "../forge/bitbucket.js";
import { isOneOf, isRecord, stringField } from "../platform/narrowing.js";
import { findProjectForge, forgeNames, projectForgeName, type Forge } from "../forge/forge.js";
import { issueExtrasFileName, ticketNoteFileName } from "../specification/specFileNames.js";
import { devpipeConfigFileName } from "../platform/worktree.js";
import { ForgeIssueTracker } from "./forgeIssueTracker.js";
import { GithubTracker } from "./github.js";
import { GitlabTracker } from "./gitlab.js";
import { JiraTracker } from "./jira.js";
import { childTicketRelation } from "./ticketContext.js";

const trackerTypes = [...forgeNames, "jira"] as const;

export type TrackerType = (typeof trackerTypes)[number];

export interface TrackerConfig {
  trackerType: TrackerType;
  projectKey?: string;
  issueType?: string;
  transitions?: Record<string, string>;
  publishOnMergeRequest?: boolean;
}

export interface TrackerTicket {
  trackerType: TrackerType;
  ticketReference: string;
  url: string;
  title: string;
  body: string;
  ticketContext?: TicketContext;
}

// The one contract devpipe speaks to a ticket tracker through. Callers know inputs and outputs
// only; how a tracker is read and written is each implementation's business (src/trackers/).
export interface Tracker {
  readonly trackerType: TrackerType;
  // The ticket with what surrounds it one hop out, where the tracker has any (ticketContext).
  fetchTicket(ticketReference: string): TrackerTicket;
  createTicket(title: string, body: string): TrackerTicket;
  commentOnTicket(ticketReference: string, commentBody: string): void;
  // False when the tracker has no workflow or no transition of that name; it says so itself.
  transitionTicket(ticketReference: string, transitionName: string): boolean;
  // A no-op on a tracker without typed links.
  linkTickets(ticketReference: string, relatedTicketReference: string): void;
}

export interface TicketComment {
  author: string;
  createdAt: string;
  body: string;
}

export interface ContextTicket {
  relation: string;
  reference: string;
  url: string;
  title: string;
  body: string;
}

export interface ReferencedTicket {
  relation: string;
  reference: string;
  url: string;
}

export interface RemoteLink {
  url: string;
  title?: string;
}

// What an --issue run records around the ticket, one hop out (specs/0030). Bodies are already
// cut to the run-off cap; omitted counts are the tracker's true totals beyond what is recorded.
export interface TicketContext {
  comments: TicketComment[];
  omittedCommentCount: number;
  parent?: ContextTicket;
  fullTickets: ContextTicket[];
  referencedTickets: ReferencedTicket[];
  omittedChildCount: number;
  omittedLinkedCount: number;
  remoteLinks: RemoteLink[];
  omittedRemoteLinkCount: number;
  truncatedTextCount: number;
}

// What index.ts threads into the run from the fetched ticket's fields (specs/0031): whether the
// summary step runs, and every cap's omitted count for the run log. Never parsed from issue.md,
// so a ticket body cannot spoof it.
export interface TicketContextRecord {
  summaryTriggered: boolean;
  omittedCommentCount: number;
  omittedChildCount: number;
  omittedLinkedCount: number;
  omittedRemoteLinkCount: number;
  truncatedTextCount: number;
}

export { childTicketRelation };

export const summaryTriggerCharacterCount = 10000;

export function readTrackerConfig(repositoryDirectory: string): TrackerConfig {
  const configPath = join(repositoryDirectory, devpipeConfigFileName);
  if (existsSync(configPath)) {
    try {
      const parsedConfig: { tracker?: unknown } = JSON.parse(readFileSync(configPath, "utf8"));
      const configuredTracker = parsedConfig.tracker;
      if (isOneOf(trackerTypes, configuredTracker)) return { trackerType: configuredTracker };
      if (isRecord(configuredTracker) && isOneOf(trackerTypes, configuredTracker.type)) {
        const { transitions, publishOnMergeRequest } = configuredTracker;
        return {
          trackerType: configuredTracker.type,
          projectKey: stringField(configuredTracker, "projectKey"),
          issueType: stringField(configuredTracker, "issueType"),
          transitions: isRecord(transitions)
            ? Object.fromEntries(Object.entries(transitions).flatMap(([event, name]) => (typeof name === "string" ? [[event, name]] : [])))
            : undefined,
          publishOnMergeRequest: typeof publishOnMergeRequest === "boolean" ? publishOnMergeRequest : undefined,
        };
      }
    } catch {}
  }
  const forgeName = projectForgeName(repositoryDirectory);
  if (!forgeName) {
    throw new Error(
      'cannot detect tracker: .devpipe.json has no "tracker" key and no forge is detectable for the default',
    );
  }
  return { trackerType: forgeName };
}

export function trackerOfConfig(trackerConfig: TrackerConfig, repositoryDirectory: string): Tracker {
  if (trackerConfig.trackerType === "jira") return new JiraTracker(trackerConfig);
  if (trackerConfig.trackerType === "github") return new GithubTracker(repositoryDirectory);
  if (trackerConfig.trackerType === "gitlab") return new GitlabTracker(repositoryDirectory);
  return new ForgeIssueTracker(new BitbucketForge(repositoryDirectory));
}

export function projectTracker(repositoryDirectory: string): Tracker {
  return trackerOfConfig(readTrackerConfig(repositoryDirectory), repositoryDirectory);
}

// A ticket with no context renders today's bytes (R6). Sections come after the body in the
// order the router's head-keeping cap should sacrifice them: comments, the bulk, go last.
export function trackerTicketMarkdown(trackerTicket: TrackerTicket): string {
  const ticketContext = trackerTicket.ticketContext;
  const extrasLine = ticketContext && ticketContext.fullTickets.length > 0 ? `Extras: ${issueExtrasFileName}\n` : "";
  return (
    `# Ticket ${trackerTicket.ticketReference} — ${trackerTicket.title}\n\n` +
    `Tracker: ${trackerTicket.trackerType}\nURL: ${trackerTicket.url}\n${extrasLine}\n${trackerTicket.body}\n` +
    (ticketContext ? ticketContextSections(ticketContext) : "")
  );
}

function ticketContextSections(ticketContext: TicketContext): string {
  const sections: string[] = [];
  const { parent } = ticketContext;
  if (parent) {
    sections.push(`## Parent\n\n${parent.reference} — ${parent.title} — ${parent.url}\n` + (parent.body ? `\n${parent.body}\n` : ""));
  }
  const linkedLines = [
    ...ticketContext.fullTickets.map(
      (fullTicket) => `- ${fullTicket.relation}: ${fullTicket.reference} — ${fullTicket.title} — ${fullTicket.url}`,
    ),
    ...ticketContext.referencedTickets.map(
      (referencedTicket) =>
        `- ${referencedTicket.relation}: ${referencedTicket.reference} — ${referencedTicket.url} (listed by reference only)`,
    ),
  ];
  if (ticketContext.omittedChildCount > 0) {
    linkedLines.push(`- ${ticketContext.omittedChildCount} child tickets omitted from ${issueExtrasFileName}`);
  }
  if (ticketContext.omittedLinkedCount > 0) {
    linkedLines.push(`- ${ticketContext.omittedLinkedCount} linked tickets omitted from ${issueExtrasFileName}`);
  }
  if (linkedLines.length > 0) sections.push(`## Linked tickets\n\n${linkedLines.join("\n")}\n`);
  if (ticketContext.remoteLinks.length > 0) {
    const remoteLinkLines = ticketContext.remoteLinks.map((remoteLink) =>
      remoteLink.title ? `- ${remoteLink.title} — ${remoteLink.url}` : `- ${remoteLink.url}`,
    );
    const omittedRemoteLinkCount = ticketContext.omittedRemoteLinkCount;
    if (omittedRemoteLinkCount > 0) {
      remoteLinkLines.push(`- ${omittedRemoteLinkCount} remote link${omittedRemoteLinkCount === 1 ? "" : "s"} omitted`);
    }
    sections.push(`## Remote links\n\n${remoteLinkLines.join("\n")}\n`);
  }
  if (ticketContext.comments.length > 0) {
    const omittedCount = ticketContext.omittedCommentCount;
    const omittedLine = omittedCount > 0 ? `${omittedCount} earlier comment${omittedCount === 1 ? "" : "s"} omitted\n\n` : "";
    const commentEntries = ticketContext.comments.map((comment) => `**${comment.author}** — ${comment.createdAt}\n\n${comment.body}\n`);
    sections.push(`## Comments\n\n${omittedLine}${commentEntries.join("\n")}`);
  }
  return sections.map((section) => `\n${section}`).join("");
}

// Linked and child tickets in full, kept out of issue.md so the router and plan read relation
// lines, not every neighbor's body. Undefined means no file is written and issue.md names none.
export function issueExtrasMarkdown(trackerTicket: TrackerTicket): string | undefined {
  const fullTickets = trackerTicket.ticketContext?.fullTickets ?? [];
  if (fullTickets.length === 0) return undefined;
  const ticketEntries = fullTickets.map(
    (fullTicket) =>
      `\n## ${fullTicket.relation} ${fullTicket.reference} — ${fullTicket.title}\n\nURL: ${fullTicket.url}\n` +
      (fullTicket.body ? `\n${fullTicket.body}\n` : ""),
  );
  return `# Linked and child tickets of ${trackerTicket.ticketReference}\n${ticketEntries.join("")}`;
}

// The router's slice of issue-extras.md: the title line and the child sections only, empty when
// there are none. A linked ticket's body is context the router reported as too much, and its
// relation line already sits in issue.md; a child can hold the ticket's work (owner, 2026-12-07).
// A section starts at a "## <relation> <reference> — <title>" line followed by a blank line and
// "URL: ", the shape issueExtrasMarkdown writes; the dash is required so a body's own
// "## References" heading over a URL line does not end its section. A ticket body can still
// forge the whole shape, but the cost is only what the router reads: the slice decides no gate.
export function childTicketSections(extrasMarkdown: string): string {
  const extrasLines = extrasMarkdown.split("\n");
  const isSectionStart = (lineIndex: number) =>
    extrasLines[lineIndex].startsWith("## ") &&
    extrasLines[lineIndex].includes(" — ") &&
    extrasLines[lineIndex + 1] === "" &&
    (extrasLines[lineIndex + 2] ?? "").startsWith("URL: ");
  const sectionStartIndexes = extrasLines.flatMap((_, lineIndex) => (isSectionStart(lineIndex) ? [lineIndex] : []));
  const childSections = sectionStartIndexes
    .map((startIndex, sectionNumber) => extrasLines.slice(startIndex, sectionStartIndexes[sectionNumber + 1] ?? extrasLines.length))
    .filter((sectionLines) => sectionLines[0].startsWith(`## ${childTicketRelation} `));
  if (childSections.length === 0) return "";
  const titleLines = extrasLines.slice(0, sectionStartIndexes[0]);
  return [...titleLines, ...childSections.flat()].join("\n");
}

// Size alone earns a summary: issue.md and issue-extras.md together over 10000 characters, the
// input the summary condenses. A link no longer triggers on its own — a small linked ticket
// gains little from a summary and is the hardest to bring under the 66% limit (owner,
// 2026-12-07). Bitbucket records no context and is never summarized.
export function ticketContextRecord(trackerTicket: TrackerTicket): TicketContextRecord {
  const ticketContext = trackerTicket.ticketContext;
  if (!ticketContext) {
    return {
      summaryTriggered: false,
      omittedCommentCount: 0,
      omittedChildCount: 0,
      omittedLinkedCount: 0,
      omittedRemoteLinkCount: 0,
      truncatedTextCount: 0,
    };
  }
  const summaryInputCharacterCount =
    trackerTicketMarkdown(trackerTicket).length + (issueExtrasMarkdown(trackerTicket)?.length ?? 0);
  return {
    summaryTriggered: summaryInputCharacterCount > summaryTriggerCharacterCount,
    omittedCommentCount: ticketContext.omittedCommentCount,
    omittedChildCount: ticketContext.omittedChildCount,
    omittedLinkedCount: ticketContext.omittedLinkedCount,
    omittedRemoteLinkCount: ticketContext.omittedRemoteLinkCount,
    truncatedTextCount: ticketContext.truncatedTextCount,
  };
}

// The task description of an --issue run from plan onward: a pointer to issue.md, never the
// ticket body — only the router gets the body (specs/0022), shaped by routerInput.ts.
export function issueTaskDescription(trackerTicket: TrackerTicket, extraInstructions: string): string {
  return (
    `Implement ${trackerTicket.trackerType} ticket ${trackerTicket.ticketReference}: ${trackerTicket.title}. ` +
    `The full ticket text is in the spec directory's issue.md.` +
    (extraInstructions ? ` Additional instructions: ${extraInstructions}` : "")
  );
}

// The forge and tracker a caller hands in, in place of the project's own. Either is a contract:
// the unit suite passes stand-in implementations, and nothing downstream can tell.
export interface RunCollaborators {
  forge?: Forge;
  tracker?: Tracker;
}

export function publishMergeRequestTicketNote(
  repositoryDirectory: string,
  ticketReference: string,
  specDirectory: string,
  runBranchName: string,
  injected: RunCollaborators = {},
): void {
  const ticketNotePath = join(specDirectory, ticketNoteFileName);
  const ticketNoteBody = existsSync(ticketNotePath)
    ? readFileSync(ticketNotePath, "utf8").trim()
    : "A merge request has been opened for this ticket.";
  const mergeRequestUrl = (injected.forge ?? findProjectForge(repositoryDirectory))?.findMergeRequestUrl(runBranchName);
  const commentBody =
    ticketNoteBody + (mergeRequestUrl ? `\n\nMR: ${mergeRequestUrl}` : `\n\nBranch: ${runBranchName}`);
  const trackerConfig = readTrackerConfig(repositoryDirectory);
  const tracker = injected.tracker ?? trackerOfConfig(trackerConfig, repositoryDirectory);
  tracker.commentOnTicket(ticketReference, commentBody);
  console.log(`ticket: note posted to ${ticketReference}`);

  const transitionName = trackerConfig.transitions?.onMergeRequestOpened;
  if (transitionName && tracker.transitionTicket(ticketReference, transitionName)) {
    console.log(`ticket: ${ticketReference} transitioned to "${transitionName}"`);
  }
}
