import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { detectForge, fetchIssueFromForge, type ForgeName } from "./forge.js";
import { rethrowRunInterruption } from "./runInterruption.js";

export type TrackerType = "github" | "gitlab" | "bitbucket" | "jira";

const trackerTypes: TrackerType[] = ["github", "gitlab", "bitbucket", "jira"];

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

export const issueExtrasFileName = "issue-extras.md";
export const childTicketRelation = "child";

const maximumFullChildTickets = 9;
const maximumFullLinkedTickets = 9;
const maximumRecordedComments = 50;
const maximumRecordedRemoteLinks = 20;
const maximumRecordedTextCharacters = 10000;
const summaryTriggerCharacterCount = 10000;
const trackerReadTimeoutMilliseconds = 30_000;
const trackerReadRetryDelayMilliseconds = 1_000;
const trackerReadOutputLimitBytes = 64 * 1024 * 1024;

export function readTrackerConfig(repositoryDirectory: string): TrackerConfig {
  const configPath = join(repositoryDirectory, ".devpipe.json");
  if (existsSync(configPath)) {
    try {
      const configuredTracker = JSON.parse(readFileSync(configPath, "utf8")).tracker;
      if (typeof configuredTracker === "string" && trackerTypes.includes(configuredTracker as TrackerType)) {
        return { trackerType: configuredTracker as TrackerType };
      }
      if (configuredTracker && trackerTypes.includes(configuredTracker.type)) {
        return {
          trackerType: configuredTracker.type,
          projectKey: configuredTracker.projectKey,
          issueType: configuredTracker.issueType,
          transitions: configuredTracker.transitions,
          publishOnMergeRequest: configuredTracker.publishOnMergeRequest,
        };
      }
    } catch {}
  }
  const forgeName = detectForge(repositoryDirectory);
  if (!forgeName) {
    throw new Error(
      'cannot detect tracker: .devpipe.json has no "tracker" key and no forge is detectable for the default',
    );
  }
  return { trackerType: forgeName };
}

// Jira REST v2 rather than v3: v2 accepts plain-text description and
// comment bodies, while v3 requires them wrapped in Atlassian Document
// Format JSON. Plain text keeps the artifact → ticket path a straight copy.
function jiraConnection(): { jiraBaseUrl: string; jiraCredentials: string } {
  const jiraBaseUrl = process.env.JIRA_BASE_URL;
  const jiraEmail = process.env.JIRA_EMAIL;
  const jiraApiToken = process.env.JIRA_API_TOKEN;
  if (!jiraBaseUrl || !jiraEmail || !jiraApiToken) {
    throw new Error("Jira tracker requires JIRA_BASE_URL, JIRA_EMAIL, and JIRA_API_TOKEN env vars");
  }
  return { jiraBaseUrl: jiraBaseUrl.replace(/\/$/, ""), jiraCredentials: `${jiraEmail}:${jiraApiToken}` };
}

function jiraRequest(apiPath: string, method: string, requestBody?: unknown): string {
  const { jiraBaseUrl, jiraCredentials } = jiraConnection();
  const curlArguments = ["-sf", "-u", jiraCredentials, "-X", method, "-H", "Content-Type: application/json"];
  if (requestBody !== undefined) curlArguments.push("-d", JSON.stringify(requestBody));
  curlArguments.push(`${jiraBaseUrl}${apiPath}`);
  return execFileSync("curl", curlArguments, { stdio: "pipe" }).toString();
}

function jiraBrowseUrl(ticketKey: string): string {
  return `${(process.env.JIRA_BASE_URL ?? "").replace(/\/$/, "")}/browse/${ticketKey}`;
}

// The ticket itself stays the gate: its read failing twice throws as before. Every other part
// degrades to a console line (specs/0030). Bitbucket Issues are gone (410 since 2026-08-20), so
// that path keeps today's title-and-body read untouched.
export function fetchTrackerTicket(repositoryDirectory: string, ticketReference: string): TrackerTicket {
  const trackerConfig = readTrackerConfig(repositoryDirectory);
  if (trackerConfig.trackerType === "jira") return fetchJiraTicket(ticketReference);
  if (trackerConfig.trackerType === "github") return fetchGithubTicket(repositoryDirectory, ticketReference);
  if (trackerConfig.trackerType === "gitlab") return fetchGitlabTicket(repositoryDirectory, ticketReference);

  const forgeIssue = fetchIssueFromForge(
    trackerConfig.trackerType as ForgeName,
    repositoryDirectory,
    ticketReference,
  );
  return {
    trackerType: trackerConfig.trackerType,
    ticketReference: forgeIssue.issueReference,
    url: forgeIssue.url,
    title: forgeIssue.title,
    body: forgeIssue.body,
  };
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
// lines, not every neighbour's body. Undefined means no file is written and issue.md names none.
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

// ---------------------------------------------------------------- tracker reads

// A read the tracker answered with "no such thing" (a Jira 404): the part is absent — no retry,
// no console line. A free-tier gap or a key-shaped word that names no issue looks like this.
class TrackerReadAbsentError extends Error {}

function blockingPause(milliseconds: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
}

// Every tracker read gets one retry after a pause. An interrupt is never retried: Ctrl+C killed
// the child, and asking again would outlive the user's stop (AC8b).
function readTrackerWithRetry<ReadResult>(
  read: () => ReadResult,
  isPermanentFailure: (readError: unknown) => boolean = () => false,
): ReadResult {
  try {
    return read();
  } catch (firstError) {
    rethrowRunInterruption(firstError, "issue fetch");
    if (firstError instanceof TrackerReadAbsentError || isPermanentFailure(firstError)) throw firstError;
  }
  blockingPause(trackerReadRetryDelayMilliseconds);
  try {
    return read();
  } catch (secondError) {
    rethrowRunInterruption(secondError, "issue fetch");
    throw secondError;
  }
}

function runTrackerRead(command: string, commandArguments: string[], workingDirectory?: string): string {
  return execFileSync(command, commandArguments, {
    cwd: workingDirectory,
    stdio: "pipe",
    timeout: trackerReadTimeoutMilliseconds,
    maxBuffer: trackerReadOutputLimitBytes,
  }).toString();
}

function readTrackerJson(
  command: string,
  commandArguments: string[],
  workingDirectory: string,
  isPermanentFailure?: (readError: unknown) => boolean,
): any {
  return readTrackerWithRetry(() => JSON.parse(runTrackerRead(command, commandArguments, workingDirectory)), isPermanentFailure);
}

function announceUnfetchablePart(partName: string): void {
  console.log(`issue: ${partName} not fetchable — continuing without it`);
}

function readContextPart<PartResult>(partName: string, read: () => PartResult): PartResult | undefined {
  try {
    return read();
  } catch (partError) {
    rethrowRunInterruption(partError, "issue fetch");
    if (!(partError instanceof TrackerReadAbsentError)) announceUnfetchablePart(partName);
    return undefined;
  }
}

// ---------------------------------------------------------------- shared context assembly

interface FetchedComment {
  author: string;
  createdAt: string;
  body: string;
  url: string;
}

interface RelatedTicketCandidate {
  relation: string;
  canonicalKey: string;
  reference: string;
  url: string;
  title?: string;
  body?: string;
}

interface RelatedTicketCandidates {
  children: RelatedTicketCandidate[];
  childTotal: number;
  linked: RelatedTicketCandidate[];
  unlistedLinkedCount: number;
}

type FullTicketReader = (candidate: RelatedTicketCandidate) => { title: string; body: string };

interface GatheredTicketContext {
  ticketKey: string;
  fetchedComments: FetchedComment[];
  commentTotal: number;
  parent?: RelatedTicketCandidate;
  candidates: RelatedTicketCandidates;
  readFullTicket: FullTicketReader;
  trackerRemoteLinks: RemoteLink[];
}

interface TruncationTally {
  truncatedTextCount: number;
}

function truncatedText(text: string, fullTextUrl: string, truncationTally: TruncationTally): string {
  if (text.length <= maximumRecordedTextCharacters) return text;
  truncationTally.truncatedTextCount += 1;
  return `${text.slice(0, maximumRecordedTextCharacters)}\n[truncated at ${maximumRecordedTextCharacters} chars — full text: ${fullTextUrl}]`;
}

const urlPattern = /https?:\/\/[^\s<>"'`[\]]+/g;
const urlTrailingPunctuation = ".,;:!?*_";

// Prose ends a URL with punctuation and markdown wraps it in a link's parentheses; neither is
// part of the address. A closing parenthesis stays when the URL itself opened one (wiki paths).
function trimmedUrl(rawUrl: string): string {
  let url = rawUrl;
  for (;;) {
    const lastCharacter = url.at(-1) ?? "";
    const parenthesisUnbalanced = lastCharacter === ")" && url.split("(").length < url.split(")").length;
    if (!urlTrailingPunctuation.includes(lastCharacter) && !parenthesisUnbalanced) return url;
    url = url.slice(0, -1);
  }
}

function extractedUrls(texts: string[]): string[] {
  const urls: string[] = [];
  for (const text of texts) {
    for (const urlMatch of text.matchAll(urlPattern)) {
      const url = trimmedUrl(urlMatch[0]);
      if (!urls.includes(url)) urls.push(url);
    }
  }
  return urls;
}

function escapedForPattern(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
}

// `#N` (the ticket's own project), `path#N` (another project) and the forge's issue URLs.
// `&#N;` entities, `page#3` anchors and URL fragments are not references.
const forgeReferencePattern = /(?<![\w./&-])(?:([\w.-]+(?:\/[\w.-]+)+)#(\d+)|#(\d+))(?!\w)/g;

function forgeMentionKeys(texts: string[], ticketProjectPath: string, issueUrlPattern: RegExp): string[] {
  const mentionKeys: string[] = [];
  const addMention = (mentionKey: string) => {
    if (!mentionKeys.includes(mentionKey)) mentionKeys.push(mentionKey);
  };
  for (const text of texts) {
    for (const referenceMatch of text.matchAll(forgeReferencePattern)) {
      addMention(referenceMatch[1] ? `${referenceMatch[1]}#${referenceMatch[2]}` : `${ticketProjectPath}#${referenceMatch[3]}`);
    }
    for (const urlMatch of text.matchAll(issueUrlPattern)) addMention(`${urlMatch[1]}#${urlMatch[2]}`);
  }
  return mentionKeys;
}

function projectRelativeReference(canonicalKey: string, ticketProjectPath: string): string {
  const keyProjectPath = canonicalKey.replace(/[#!&]\d+$/, "");
  return keyProjectPath === ticketProjectPath ? canonicalKey.slice(ticketProjectPath.length) : canonicalKey;
}

function readRelatedTicket(
  candidate: RelatedTicketCandidate,
  readFullTicket: FullTicketReader,
  truncationTally: TruncationTally,
): ContextTicket | undefined {
  const fullTicket =
    candidate.body !== undefined
      ? { title: candidate.title ?? "", body: candidate.body }
      : readContextPart(`${candidate.relation} ${candidate.reference}`, () => readFullTicket(candidate));
  if (!fullTicket) return undefined;
  return {
    relation: candidate.relation,
    reference: candidate.reference,
    url: candidate.url,
    title: fullTicket.title || candidate.title || "",
    body: truncatedText(fullTicket.body, candidate.url, truncationTally),
  };
}

// Each related ticket is recorded once, under the first relation in precedence order — parent,
// child, native link, closed by, mentioned — which is the order trackers hand candidates in.
// Only the first nine of each group are read; the rest stay listed by reference (R5a).
function selectRelatedTickets(
  excludedKeys: string[],
  candidates: RelatedTicketCandidates,
  readFullTicket: FullTicketReader,
  truncationTally: TruncationTally,
): Pick<TicketContext, "fullTickets" | "referencedTickets" | "omittedChildCount" | "omittedLinkedCount"> {
  const seenKeys = new Set(excludedKeys);
  const unseenCandidates = (candidateList: RelatedTicketCandidate[]) =>
    candidateList.filter((candidate) => {
      if (seenKeys.has(candidate.canonicalKey)) return false;
      seenKeys.add(candidate.canonicalKey);
      return true;
    });
  const children = unseenCandidates(candidates.children);
  const linked = unseenCandidates(candidates.linked);
  const fullTickets: ContextTicket[] = [];
  const referencedTickets: ReferencedTicket[] = [];
  for (const [candidateGroup, fullTicketCap] of [
    [children, maximumFullChildTickets],
    [linked, maximumFullLinkedTickets],
  ] as const) {
    for (const candidate of candidateGroup.slice(0, fullTicketCap)) {
      const fullTicket = readRelatedTicket(candidate, readFullTicket, truncationTally);
      if (fullTicket) fullTickets.push(fullTicket);
    }
    for (const { relation, reference, url } of candidateGroup.slice(fullTicketCap)) referencedTickets.push({ relation, reference, url });
  }
  const childrenReadCount = Math.min(children.length, maximumFullChildTickets);
  const linkedReadCount = Math.min(linked.length, maximumFullLinkedTickets);
  return {
    fullTickets,
    referencedTickets,
    omittedChildCount: Math.max(candidates.childTotal, children.length) - childrenReadCount,
    omittedLinkedCount: linked.length + candidates.unlistedLinkedCount - linkedReadCount,
  };
}

function dedupedRemoteLinks(trackerRemoteLinks: RemoteLink[], texts: string[]): RemoteLink[] {
  const dedupedLinks: RemoteLink[] = [];
  for (const remoteLink of [...trackerRemoteLinks, ...extractedUrls(texts).map((url) => ({ url }))]) {
    if (!dedupedLinks.some((recordedLink) => recordedLink.url === remoteLink.url)) dedupedLinks.push(remoteLink);
  }
  return dedupedLinks;
}

// The rank only picks which links survive the cap: tracker-stored links, the body, recorded
// comments newest first, then comments the 50-comment cap dropped, newest first (specs/0031 AC6).
// Survivors render in the pre-cap order — stored links, body, comments as fetched — so a ticket
// at or under the cap records the same section bytes as before (AC6b). Both lists dedupe the same
// URL set with stored links first, so a survivor's entry is identical in either. Text URLs come
// from untruncated texts.
function cappedRemoteLinks(
  trackerRemoteLinks: RemoteLink[],
  body: string,
  commentsInFetchOrder: FetchedComment[],
  recordedComments: FetchedComment[],
  droppedComments: FetchedComment[],
): { remoteLinks: RemoteLink[]; omittedRemoteLinkCount: number } {
  const newestFirstBodies = (comments: FetchedComment[]) => [...comments].reverse().map((comment) => comment.body);
  const rankedLinks = dedupedRemoteLinks(trackerRemoteLinks, [
    body,
    ...newestFirstBodies(recordedComments),
    ...newestFirstBodies(droppedComments),
  ]);
  const survivingUrls = new Set(rankedLinks.slice(0, maximumRecordedRemoteLinks).map((remoteLink) => remoteLink.url));
  const linksInRecordedOrder = dedupedRemoteLinks(trackerRemoteLinks, [body, ...commentsInFetchOrder.map((comment) => comment.body)]);
  return {
    remoteLinks: linksInRecordedOrder.filter((remoteLink) => survivingUrls.has(remoteLink.url)),
    omittedRemoteLinkCount: Math.max(0, rankedLinks.length - maximumRecordedRemoteLinks),
  };
}

function ticketWithContext(baseTicket: TrackerTicket, gathered: GatheredTicketContext): TrackerTicket {
  const oldestFirstComments = [...gathered.fetchedComments].sort((left, right) =>
    left.createdAt < right.createdAt ? -1 : left.createdAt > right.createdAt ? 1 : 0,
  );
  const droppedCommentCount = Math.max(0, oldestFirstComments.length - maximumRecordedComments);
  const keptComments = oldestFirstComments.slice(droppedCommentCount);
  const droppedComments = oldestFirstComments.slice(0, droppedCommentCount);
  const truncationTally: TruncationTally = { truncatedTextCount: 0 };
  const parent = gathered.parent && readRelatedTicket(gathered.parent, gathered.readFullTicket, truncationTally);
  const excludedKeys = [gathered.ticketKey, ...(gathered.parent ? [gathered.parent.canonicalKey] : [])];
  const relatedTickets = selectRelatedTickets(excludedKeys, gathered.candidates, gathered.readFullTicket, truncationTally);
  const comments = keptComments.map(({ author, createdAt, body, url }) => ({
    author,
    createdAt,
    body: truncatedText(body, url, truncationTally),
  }));
  const recordedBody = truncatedText(baseTicket.body, baseTicket.url, truncationTally);
  return {
    ...baseTicket,
    body: recordedBody,
    ticketContext: {
      comments,
      omittedCommentCount: Math.max(gathered.commentTotal, gathered.fetchedComments.length) - keptComments.length,
      parent,
      ...relatedTickets,
      ...cappedRemoteLinks(gathered.trackerRemoteLinks, baseTicket.body, gathered.fetchedComments, keptComments, droppedComments),
      truncatedTextCount: truncationTally.truncatedTextCount,
    },
  };
}

// ---------------------------------------------------------------- GitHub

const githubRelationParts = {
  parent: "parent",
  subIssues: "sub-issues",
  blockedBy: "blocked-by links",
  blocking: "blocking links",
  closedByPullRequestsReferences: "closing pull requests",
} as const;

type GithubRelationField = keyof typeof githubRelationParts;

const githubCommentPageSize = 100;

function isUnknownJsonFieldRejection(readError: unknown): boolean {
  return String((readError as { stderr?: unknown } | undefined)?.stderr ?? "").includes("Unknown JSON field");
}

// owner/repo#N for an issue or pull request URL: one number space per repository.
function githubCanonicalKey(url: string): string | undefined {
  const urlMatch = /^https?:\/\/[^/]+\/([^/]+\/[^/]+)\/(?:issues|pull)\/(\d+)/.exec(url);
  return urlMatch ? `${urlMatch[1]}#${urlMatch[2]}` : undefined;
}

// Older gh releases reject the newer --json fields outright (AC8e). One field at a time then
// costs only the parts that release lacks; a rejection is deterministic, so it is not retried.
function githubRelationFields(repositoryDirectory: string, ticketUrl: string): Partial<Record<GithubRelationField, any>> {
  const relationFields = Object.keys(githubRelationParts) as GithubRelationField[];
  const readFields = (requestedFields: GithubRelationField[]) =>
    readTrackerJson("gh", ["issue", "view", ticketUrl, "--json", requestedFields.join(",")], repositoryDirectory, isUnknownJsonFieldRejection);
  try {
    return readFields(relationFields);
  } catch (relationsError) {
    rethrowRunInterruption(relationsError, "issue fetch");
    const fieldValues: Partial<Record<GithubRelationField, any>> = {};
    for (const relationField of relationFields) {
      if (!isUnknownJsonFieldRejection(relationsError)) {
        announceUnfetchablePart(githubRelationParts[relationField]);
        continue;
      }
      const fieldValue = readContextPart(githubRelationParts[relationField], () => readFields([relationField])[relationField]);
      if (fieldValue !== undefined) fieldValues[relationField] = fieldValue;
    }
    return fieldValues;
  }
}

// gh's comment export carries no total and an undocumented page cap, so the newest 50 come from
// REST pages located by the issue's comment count — at most two pages.
function githubComments(repositoryDirectory: string, issueApiPath: string): { fetchedComments: FetchedComment[]; commentTotal: number } {
  const commentTotal = Number(readTrackerJson("gh", ["api", issueApiPath], repositoryDirectory).comments ?? 0);
  const firstWantedIndex = Math.max(0, commentTotal - maximumRecordedComments);
  const fetchedComments: FetchedComment[] = [];
  for (let page = Math.floor(firstWantedIndex / githubCommentPageSize) + 1; (page - 1) * githubCommentPageSize < commentTotal; page++) {
    const pageComments: any[] = readTrackerJson(
      "gh",
      ["api", `${issueApiPath}/comments?per_page=${githubCommentPageSize}&page=${page}`],
      repositoryDirectory,
    );
    pageComments.forEach((comment, commentIndex) => {
      if ((page - 1) * githubCommentPageSize + commentIndex < firstWantedIndex) return;
      fetchedComments.push({ author: comment.user?.login ?? "", createdAt: comment.created_at ?? "", body: comment.body ?? "", url: comment.html_url ?? "" });
    });
    if (pageComments.length < githubCommentPageSize) break;
  }
  return { fetchedComments, commentTotal };
}

function fetchGithubTicket(repositoryDirectory: string, ticketReference: string): TrackerTicket {
  const issueJson = readTrackerJson("gh", ["issue", "view", ticketReference, "--json", "number,title,body,url"], repositoryDirectory);
  const ticketUrl: string = issueJson.url;
  const baseTicket: TrackerTicket = {
    trackerType: "github",
    ticketReference: `#${issueJson.number}`,
    url: ticketUrl,
    title: issueJson.title,
    body: issueJson.body ?? "",
  };
  const ticketKey = githubCanonicalKey(ticketUrl);
  if (!ticketKey) return baseTicket;
  const ticketOrigin = new URL(ticketUrl).origin;
  const ticketRepository = ticketKey.replace(/#\d+$/, "");

  const { fetchedComments, commentTotal } = readContextPart("comments", () =>
    githubComments(repositoryDirectory, `repos/${ticketRepository}/issues/${issueJson.number}`),
  ) ?? { fetchedComments: [], commentTotal: 0 };
  const relationFields = githubRelationFields(repositoryDirectory, ticketUrl);

  const candidateOf = (relation: string, node: any, pathKind: "issues" | "pull"): RelatedTicketCandidate | undefined => {
    const nodeRepository = node?.repository?.nameWithOwner ?? (node?.repository?.owner?.login && `${node.repository.owner.login}/${node.repository.name}`);
    const url: string | undefined = node?.url ?? (nodeRepository && node?.number && `${ticketOrigin}/${nodeRepository}/${pathKind}/${node.number}`);
    const canonicalKey = url && githubCanonicalKey(url);
    if (!url || !canonicalKey) return undefined;
    return { relation, canonicalKey, reference: projectRelativeReference(canonicalKey, ticketRepository), url, title: node.title };
  };
  const candidatesOf = (relation: string, nodes: any[] | undefined, pathKind: "issues" | "pull") =>
    (nodes ?? []).flatMap((node) => candidateOf(relation, node, pathKind) ?? []);
  const connectionNodes = (connection: any): any[] => connection?.nodes ?? [];
  const unlistedCount = (connection: any) => Math.max(0, (connection?.totalCount ?? 0) - connectionNodes(connection).length);

  const issueUrlPattern = new RegExp(`${escapedForPattern(ticketOrigin)}/([\\w.-]+/[\\w.-]+)/issues/(\\d+)`, "g");
  const mentionTexts = [baseTicket.body, ...fetchedComments.map((comment) => comment.body)];
  const mentionCandidates = forgeMentionKeys(mentionTexts, ticketRepository, issueUrlPattern).map((mentionKey) => {
    const [mentionRepository, mentionNumber] = mentionKey.split("#");
    return {
      relation: "mentioned",
      canonicalKey: mentionKey,
      reference: projectRelativeReference(mentionKey, ticketRepository),
      url: `${ticketOrigin}/${mentionRepository}/issues/${mentionNumber}`,
    };
  });

  const children = candidatesOf(childTicketRelation, connectionNodes(relationFields.subIssues), "issues");
  return ticketWithContext(baseTicket, {
    ticketKey,
    fetchedComments,
    commentTotal,
    parent: relationFields.parent ? candidateOf("parent", relationFields.parent, "issues") : undefined,
    candidates: {
      children,
      childTotal: relationFields.subIssues?.totalCount ?? children.length,
      linked: [
        ...candidatesOf("blocked by", connectionNodes(relationFields.blockedBy), "issues"),
        ...candidatesOf("blocking", connectionNodes(relationFields.blocking), "issues"),
        ...candidatesOf("closed by", relationFields.closedByPullRequestsReferences, "pull"),
        ...mentionCandidates,
      ],
      unlistedLinkedCount: unlistedCount(relationFields.blockedBy) + unlistedCount(relationFields.blocking),
    },
    readFullTicket: (candidate) => {
      const viewCommand = candidate.url.includes("/pull/") ? "pr" : "issue";
      const relatedJson = readTrackerJson("gh", [viewCommand, "view", candidate.url, "--json", "number,title,body,url"], repositoryDirectory);
      return { title: relatedJson.title ?? "", body: relatedJson.body ?? "" };
    },
    trackerRemoteLinks: [],
  });
}

// ---------------------------------------------------------------- GitLab

// One page of children at GitLab's 100-node maximum, so the overflow past the nine read in full is
// still listed by reference (R5a); `count` gives the true total beyond the page.
const gitlabChildPageSize = 100;
const gitlabHierarchyQuery =
  "query($fullPath: ID!, $iid: String!) { project(fullPath: $fullPath) { workItems(iid: $iid) { nodes { widgets { type " +
  "... on WorkItemWidgetHierarchy { parent { ...relatedWorkItem } " +
  `children(first: ${gitlabChildPageSize}) { count nodes { ...relatedWorkItem } } } } } } } } ` +
  "fragment relatedWorkItem on WorkItem { iid title webUrl reference(full: true) " +
  "widgets { type ... on WorkItemWidgetDescription { description } } }";

// group/project#N for issues and work items, group/project!N for merge requests.
function gitlabCanonicalKey(webUrl: string): string {
  const urlMatch = /^https?:\/\/[^/]+\/(.+?)\/-\/(issues|work_items|merge_requests)\/(\d+)/.exec(webUrl);
  if (!urlMatch) return webUrl;
  return `${urlMatch[1]}${urlMatch[2] === "merge_requests" ? "!" : "#"}${urlMatch[3]}`;
}

function gitlabProjectApiPath(projectPath: string): string {
  return `projects/${encodeURIComponent(projectPath)}`;
}

function gitlabDescription(workItem: any): string {
  return (workItem?.widgets ?? []).find((widget: any) => widget?.type === "DESCRIPTION")?.description ?? "";
}

function gitlabWorkItemCandidate(relation: string, workItem: any, ticketProjectPath: string): RelatedTicketCandidate | undefined {
  if (!workItem?.webUrl) return undefined;
  const fullReference: string = workItem.reference ?? gitlabCanonicalKey(workItem.webUrl);
  return {
    relation,
    canonicalKey: gitlabCanonicalKey(workItem.webUrl),
    reference: fullReference.startsWith(`${ticketProjectPath}#`) ? fullReference.slice(ticketProjectPath.length) : fullReference,
    url: workItem.webUrl,
    title: workItem.title ?? "",
    body: gitlabDescription(workItem),
  };
}

function fetchGitlabTicket(repositoryDirectory: string, ticketReference: string): TrackerTicket {
  const issueJson = readTrackerJson("glab", ["issue", "view", ticketReference, "--output", "json"], repositoryDirectory);
  const ticketUrl: string = issueJson.web_url;
  const baseTicket: TrackerTicket = {
    trackerType: "gitlab",
    ticketReference: `#${issueJson.iid}`,
    url: ticketUrl,
    title: issueJson.title,
    body: issueJson.description ?? "",
  };
  const ticketKey = gitlabCanonicalKey(ticketUrl);
  const ticketProjectPath: string = issueJson.references?.full?.replace(/#\d+$/, "") ?? ticketKey.replace(/#\d+$/, "");
  if (!ticketProjectPath || ticketKey === ticketUrl) return baseTicket;
  const ticketOrigin = new URL(ticketUrl).origin;
  const projectWebUrl = ticketUrl.slice(0, ticketUrl.indexOf("/-/"));
  const issueApiPath = `${gitlabProjectApiPath(ticketProjectPath)}/issues/${issueJson.iid}`;

  const notes: any[] =
    readContextPart("comments", () =>
      readTrackerJson(
        "glab",
        ["api", `${issueApiPath}/notes?sort=desc&order_by=created_at&activity_filter=only_comments&per_page=${maximumRecordedComments}`],
        repositoryDirectory,
      ),
    ) ?? [];
  const fetchedComments = notes
    .filter((note) => note?.system !== true)
    .map((note) => ({ author: note.author?.username ?? "", createdAt: note.created_at ?? "", body: note.body ?? "", url: `${ticketUrl}#note_${note.id}` }));
  const issueLinks: any[] = readContextPart("issue links", () => readTrackerJson("glab", ["api", `${issueApiPath}/links`], repositoryDirectory)) ?? [];
  const closingMergeRequests: any[] =
    readContextPart("closing merge requests", () => readTrackerJson("glab", ["api", `${issueApiPath}/closed_by`], repositoryDirectory)) ?? [];
  // Free-tier instances and older GitLab answer without a hierarchy widget: absent, silently.
  const hierarchyResponse = readContextPart("parent and child tickets", () =>
    readTrackerJson(
      "glab",
      ["api", "graphql", "-f", `query=${gitlabHierarchyQuery}`, "-f", `fullPath=${ticketProjectPath}`, "-f", `iid=${issueJson.iid}`],
      repositoryDirectory,
    ),
  );
  const hierarchyWidget = (hierarchyResponse?.data?.project?.workItems?.nodes?.[0]?.widgets ?? []).find(
    (widget: any) => widget?.type === "HIERARCHY",
  );
  const epicParent: RelatedTicketCandidate | undefined = issueJson.epic
    ? {
        relation: "parent",
        canonicalKey: issueJson.epic.web_url ?? issueJson.epic.url ?? `&${issueJson.epic.iid}`,
        reference: `&${issueJson.epic.iid}`,
        url: issueJson.epic.web_url ?? issueJson.epic.url ?? "",
        title: issueJson.epic.title ?? "",
        body: "",
      }
    : undefined;

  const relatedCandidate = (relation: string, webUrl: string | undefined, title: string, body?: string): RelatedTicketCandidate[] => {
    if (!webUrl) return [];
    const canonicalKey = gitlabCanonicalKey(webUrl);
    return [{ relation, canonicalKey, reference: projectRelativeReference(canonicalKey, ticketProjectPath), url: webUrl, title, body }];
  };
  const issueUrlPattern = new RegExp(`${escapedForPattern(ticketOrigin)}/([\\w.-]+(?:/[\\w.-]+)*?)/-/issues/(\\d+)`, "g");
  const mentionTexts = [baseTicket.body, ...fetchedComments.map((comment) => comment.body)];
  const mentionCandidates = forgeMentionKeys(mentionTexts, ticketProjectPath, issueUrlPattern).flatMap((mentionKey) => {
    const [mentionProjectPath, mentionIid] = mentionKey.split("#");
    const mentionUrl = mentionProjectPath === ticketProjectPath ? `${projectWebUrl}/-/issues/${mentionIid}` : `${ticketOrigin}/${mentionProjectPath}/-/issues/${mentionIid}`;
    return relatedCandidate("mentioned", mentionUrl, "");
  });

  const children = (hierarchyWidget?.children?.nodes ?? []).flatMap(
    (workItem: any) => gitlabWorkItemCandidate(childTicketRelation, workItem, ticketProjectPath) ?? [],
  );
  return ticketWithContext(baseTicket, {
    ticketKey,
    fetchedComments,
    commentTotal: issueJson.user_notes_count ?? fetchedComments.length,
    parent: gitlabWorkItemCandidate("parent", hierarchyWidget?.parent, ticketProjectPath) ?? epicParent,
    candidates: {
      children,
      childTotal: hierarchyWidget?.children?.count ?? children.length,
      linked: [
        ...issueLinks.flatMap((issueLink) => relatedCandidate(issueLink.link_type ?? "relates_to", issueLink.web_url, issueLink.title ?? "")),
        ...closingMergeRequests.flatMap((mergeRequest) =>
          relatedCandidate("closed by", mergeRequest.web_url, mergeRequest.title ?? "", mergeRequest.description ?? ""),
        ),
        ...mentionCandidates,
      ],
      unlistedLinkedCount: 0,
    },
    readFullTicket: (candidate) => {
      const [, projectPath, separator, iid] = /^(.+)([#!])(\d+)$/.exec(candidate.canonicalKey) ?? [];
      if (!projectPath) throw new Error(`no GitLab reference in ${candidate.canonicalKey}`);
      const collection = separator === "!" ? "merge_requests" : "issues";
      const relatedJson = readTrackerJson("glab", ["api", `${gitlabProjectApiPath(projectPath)}/${collection}/${iid}`], repositoryDirectory);
      return { title: relatedJson.title ?? "", body: relatedJson.description ?? "" };
    },
    trackerRemoteLinks: [],
  });
}

// ---------------------------------------------------------------- Jira

// Status-aware twin of jiraRequest for the context reads (solution hybrid): `-f` folds a 404
// (absent: no remote links, a key-shaped word that names no issue) and a 5xx into one exit code.
function jiraContextRead(apiPath: string): any {
  const { jiraBaseUrl, jiraCredentials } = jiraConnection();
  return readTrackerWithRetry(() => {
    const curlOutput = runTrackerRead("curl", ["-s", "-u", jiraCredentials, "-w", "\n%{http_code}", `${jiraBaseUrl}${apiPath}`]);
    const statusSeparatorIndex = curlOutput.lastIndexOf("\n");
    const statusCode = Number(curlOutput.slice(statusSeparatorIndex + 1).trim());
    if (statusCode === 404) throw new TrackerReadAbsentError(`Jira ${apiPath}: HTTP 404`);
    if (!(statusCode >= 200 && statusCode < 300)) throw new Error(`Jira ${apiPath}: HTTP ${statusCode}`);
    return JSON.parse(curlOutput.slice(0, statusSeparatorIndex));
  });
}

// The embedded comment page may be capped; the comment endpoint is paged from its true total
// so the newest 50 arrive even behind a small page size.
function jiraComments(issueKey: string, embeddedCommentPage: any): { fetchedComments: FetchedComment[]; commentTotal: number } {
  const commentTotal = Number(embeddedCommentPage?.total ?? 0);
  const commentOf = (comment: any): FetchedComment => ({
    author: comment.author?.displayName ?? "",
    createdAt: comment.created ?? "",
    body: comment.body ?? "",
    url: `${jiraBrowseUrl(issueKey)}?focusedCommentId=${comment.id}`,
  });
  const embeddedComments: any[] = embeddedCommentPage?.comments ?? [];
  if (embeddedComments.length >= commentTotal) return { fetchedComments: embeddedComments.map(commentOf), commentTotal };
  const fetchedComments: FetchedComment[] = [];
  for (let startAt = Math.max(0, commentTotal - maximumRecordedComments); startAt < commentTotal; ) {
    const pageComments: any[] =
      jiraContextRead(`/rest/api/2/issue/${issueKey}/comment?startAt=${startAt}&maxResults=${maximumRecordedComments}&orderBy=created`)
        .comments ?? [];
    if (pageComments.length === 0) break;
    fetchedComments.push(...pageComments.map(commentOf));
    startAt += pageComments.length;
  }
  return { fetchedComments, commentTotal };
}

// Jira Cloud moved JQL search to /search/jql; Server and Data Center keep /search.
function jiraChildSearch(issueKey: string): { issues: any[]; total: number } {
  const searchQuery = `jql=${encodeURIComponent(`parent = ${issueKey}`)}&fields=summary,description&maxResults=100`;
  let searchResponse: any;
  try {
    searchResponse = jiraContextRead(`/rest/api/2/search/jql?${searchQuery}`);
  } catch (searchError) {
    if (!(searchError instanceof TrackerReadAbsentError)) throw searchError;
    searchResponse = jiraContextRead(`/rest/api/2/search?${searchQuery}`);
  }
  const issues: any[] = searchResponse.issues ?? [];
  return { issues, total: Number(searchResponse.total ?? issues.length) };
}

// Any project's key is a mention: each is probed alone, and a 404 is silent, so `UTF-8` costs
// one request and no noise (a JQL `key in (…)` fails outright on one unknown key).
const jiraKeyPattern = /(?<![\w-])([A-Z][A-Z0-9_]+-\d+)(?![\w-])/g;

function fetchJiraTicket(ticketReference: string): TrackerTicket {
  const { jiraBaseUrl, jiraCredentials } = jiraConnection();
  const issueApiUrl = `${jiraBaseUrl}/rest/api/2/issue/${ticketReference}?fields=summary,description,comment,issuelinks,parent,subtasks`;
  const issueJson = readTrackerWithRetry(() => JSON.parse(runTrackerRead("curl", ["-sf", "-u", jiraCredentials, issueApiUrl])));
  const ticketKey: string = issueJson.key;
  const issueFields = issueJson.fields ?? {};
  const baseTicket: TrackerTicket = {
    trackerType: "jira",
    ticketReference: ticketKey,
    url: jiraBrowseUrl(ticketKey),
    title: issueFields.summary ?? "",
    body: issueFields.description ?? "",
  };

  const { fetchedComments, commentTotal } = readContextPart("comments", () => jiraComments(ticketKey, issueFields.comment)) ?? {
    fetchedComments: [],
    commentTotal: 0,
  };
  const childSearch = readContextPart("child tickets", () => jiraChildSearch(ticketKey));
  const remoteLinks: any[] = readContextPart("remote links", () => jiraContextRead(`/rest/api/2/issue/${ticketKey}/remotelink`)) ?? [];

  const candidateOf = (relation: string, issueKey: string, title?: string, body?: string): RelatedTicketCandidate => ({
    relation,
    canonicalKey: issueKey,
    reference: issueKey,
    url: jiraBrowseUrl(issueKey),
    title,
    body,
  });
  const searchedChildren = new Map<string, any>((childSearch?.issues ?? []).map((childIssue) => [childIssue.key, childIssue]));
  const subtaskKeys: string[] = (issueFields.subtasks ?? []).map((subtask: any) => subtask.key);
  const childOf = (childKey: string, fallbackTitle?: string): RelatedTicketCandidate => {
    const searchedChild = searchedChildren.get(childKey);
    return searchedChild
      ? candidateOf(childTicketRelation, childKey, searchedChild.fields?.summary ?? "", searchedChild.fields?.description ?? "")
      : candidateOf(childTicketRelation, childKey, fallbackTitle);
  };
  const children = [
    ...(issueFields.subtasks ?? []).map((subtask: any) => childOf(subtask.key, subtask.fields?.summary)),
    ...[...searchedChildren.keys()].filter((childKey) => !subtaskKeys.includes(childKey)).map((childKey) => childOf(childKey)),
  ];
  const unsearchedSubtaskCount = subtaskKeys.filter((subtaskKey) => !searchedChildren.has(subtaskKey)).length;

  const issueLinkCandidates = (issueFields.issuelinks ?? []).flatMap((issueLink: any) => {
    const linkedIssue = issueLink.outwardIssue ?? issueLink.inwardIssue;
    if (!linkedIssue?.key) return [];
    const relation = (issueLink.outwardIssue ? issueLink.type?.outward : issueLink.type?.inward) ?? issueLink.type?.name ?? "linked";
    return [candidateOf(relation, linkedIssue.key, linkedIssue.fields?.summary)];
  });
  const mentionKeys = [baseTicket.body, ...fetchedComments.map((comment) => comment.body)].flatMap((text) =>
    [...text.matchAll(jiraKeyPattern)].map((keyMatch) => keyMatch[1]),
  );

  return ticketWithContext(baseTicket, {
    ticketKey,
    fetchedComments,
    commentTotal,
    parent: issueFields.parent?.key ? candidateOf("parent", issueFields.parent.key, issueFields.parent.fields?.summary) : undefined,
    candidates: {
      children,
      childTotal: Math.max(children.length, (childSearch?.total ?? 0) + unsearchedSubtaskCount),
      linked: [...issueLinkCandidates, ...[...new Set(mentionKeys)].map((mentionKey) => candidateOf("mentioned", mentionKey))],
      unlistedLinkedCount: 0,
    },
    readFullTicket: (candidate) => {
      const relatedJson = jiraContextRead(`/rest/api/2/issue/${candidate.canonicalKey}?fields=summary,description`);
      return { title: relatedJson.fields?.summary ?? "", body: relatedJson.fields?.description ?? "" };
    },
    trackerRemoteLinks: remoteLinks.flatMap((remoteLink) =>
      remoteLink?.object?.url ? [{ url: remoteLink.object.url, title: remoteLink.object.title || undefined }] : [],
    ),
  });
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

function bitbucketRepositoryPath(repositoryDirectory: string): string {
  const remoteUrl = execFileSync("git", ["remote", "get-url", "origin"], {
    cwd: repositoryDirectory,
    stdio: "pipe",
  })
    .toString()
    .trim();
  const repositoryPath = /bitbucket[^/:]*[/:]([^/]+\/[^/.]+)/.exec(remoteUrl)?.[1];
  if (!repositoryPath) throw new Error(`cannot parse Bitbucket repository from remote: ${remoteUrl}`);
  return repositoryPath;
}

function bitbucketAuthenticationArguments(): string[] {
  return process.env.BITBUCKET_USERNAME && process.env.BITBUCKET_APP_PASSWORD
    ? ["-u", `${process.env.BITBUCKET_USERNAME}:${process.env.BITBUCKET_APP_PASSWORD}`]
    : [];
}

export function createTrackerTicket(
  repositoryDirectory: string,
  title: string,
  body: string,
): TrackerTicket {
  const trackerConfig = readTrackerConfig(repositoryDirectory);

  if (trackerConfig.trackerType === "github") {
    const createdUrl = execFileSync("gh", ["issue", "create", "--title", title, "--body", body], {
      cwd: repositoryDirectory,
      stdio: "pipe",
    })
      .toString()
      .trim();
    const issueNumber = /\/issues\/(\d+)/.exec(createdUrl)?.[1] ?? "";
    return { trackerType: "github", ticketReference: `#${issueNumber}`, url: createdUrl, title, body };
  }

  if (trackerConfig.trackerType === "gitlab") {
    const createOutput = execFileSync(
      "glab",
      ["issue", "create", "--title", title, "--description", body, "--yes"],
      { cwd: repositoryDirectory, stdio: "pipe" },
    )
      .toString()
      .trim();
    const createdUrl = createOutput.split("\n").find((line) => line.startsWith("http")) ?? "";
    const issueNumber = /\/issues\/(\d+)/.exec(createdUrl)?.[1] ?? "";
    return { trackerType: "gitlab", ticketReference: `#${issueNumber}`, url: createdUrl, title, body };
  }

  if (trackerConfig.trackerType === "bitbucket") {
    const repositoryPath = bitbucketRepositoryPath(repositoryDirectory);
    const issueJson = JSON.parse(
      execFileSync(
        "curl",
        [
          "-sf",
          ...bitbucketAuthenticationArguments(),
          "-X",
          "POST",
          "-H",
          "Content-Type: application/json",
          "-d",
          JSON.stringify({ title, content: { raw: body } }),
          `https://api.bitbucket.org/2.0/repositories/${repositoryPath}/issues`,
        ],
        { stdio: "pipe" },
      ).toString(),
    );
    return {
      trackerType: "bitbucket",
      ticketReference: `#${issueJson.id}`,
      url: issueJson.links?.html?.href ?? "",
      title,
      body,
    };
  }

  if (!trackerConfig.projectKey) {
    throw new Error("Jira tracker requires a projectKey in .devpipe.json tracker config");
  }
  const createdJson = JSON.parse(
    jiraRequest("/rest/api/2/issue", "POST", {
      fields: {
        project: { key: trackerConfig.projectKey },
        summary: title,
        description: body,
        issuetype: { name: trackerConfig.issueType ?? "Task" },
      },
    }),
  );
  return {
    trackerType: "jira",
    ticketReference: createdJson.key,
    url: jiraBrowseUrl(createdJson.key),
    title,
    body,
  };
}

export function commentTrackerTicket(
  repositoryDirectory: string,
  ticketReference: string,
  commentBody: string,
): void {
  const trackerConfig = readTrackerConfig(repositoryDirectory);
  const bareReference = ticketReference.replace(/^#/, "");

  if (trackerConfig.trackerType === "github") {
    execFileSync("gh", ["issue", "comment", bareReference, "--body", commentBody], {
      cwd: repositoryDirectory,
      stdio: "pipe",
    });
  } else if (trackerConfig.trackerType === "gitlab") {
    execFileSync("glab", ["issue", "note", bareReference, "--message", commentBody], {
      cwd: repositoryDirectory,
      stdio: "pipe",
    });
  } else if (trackerConfig.trackerType === "bitbucket") {
    const repositoryPath = bitbucketRepositoryPath(repositoryDirectory);
    execFileSync(
      "curl",
      [
        "-sf",
        ...bitbucketAuthenticationArguments(),
        "-X",
        "POST",
        "-H",
        "Content-Type: application/json",
        "-d",
        JSON.stringify({ content: { raw: commentBody } }),
        `https://api.bitbucket.org/2.0/repositories/${repositoryPath}/issues/${bareReference}/comments`,
      ],
      { stdio: "pipe" },
    );
  } else {
    jiraRequest(`/rest/api/2/issue/${ticketReference}/comment`, "POST", { body: commentBody });
  }
}

export function transitionTrackerTicket(
  repositoryDirectory: string,
  ticketReference: string,
  transitionName: string,
): boolean {
  const trackerConfig = readTrackerConfig(repositoryDirectory);
  if (trackerConfig.trackerType !== "jira") {
    console.log(
      `ticket: ${trackerConfig.trackerType} has no workflow transitions — skipping "${transitionName}"`,
    );
    return false;
  }
  const transitionsJson = JSON.parse(jiraRequest(`/rest/api/2/issue/${ticketReference}/transitions`, "GET"));
  const matchedTransition = (transitionsJson.transitions ?? []).find(
    (candidate: { id: string; name: string }) =>
      candidate.name.toLowerCase() === transitionName.toLowerCase(),
  );
  if (!matchedTransition) {
    console.log(`ticket: no transition named "${transitionName}" available on ${ticketReference} — skipping`);
    return false;
  }
  jiraRequest(`/rest/api/2/issue/${ticketReference}/transitions`, "POST", {
    transition: { id: matchedTransition.id },
  });
  return true;
}

export function linkTrackerTickets(
  repositoryDirectory: string,
  ticketReference: string,
  relatedTicketReference: string,
): void {
  const trackerConfig = readTrackerConfig(repositoryDirectory);
  if (trackerConfig.trackerType !== "jira") return;
  jiraRequest("/rest/api/2/issueLink", "POST", {
    type: { name: "Relates" },
    inwardIssue: { key: ticketReference },
    outwardIssue: { key: relatedTicketReference },
  });
}

function lookupMergeRequestUrl(repositoryDirectory: string, branchName: string): string | undefined {
  const forgeName = detectForge(repositoryDirectory);
  try {
    if (forgeName === "github") {
      return JSON.parse(
        execFileSync("gh", ["pr", "view", branchName, "--json", "url"], {
          cwd: repositoryDirectory,
          stdio: "pipe",
        }).toString(),
      ).url;
    }
    if (forgeName === "gitlab") {
      return JSON.parse(
        execFileSync("glab", ["mr", "view", branchName, "--output", "json"], {
          cwd: repositoryDirectory,
          stdio: "pipe",
        }).toString(),
      ).web_url;
    }
  } catch (lookupError) {
    rethrowRunInterruption(lookupError, "merge request lookup");
  }
  return undefined;
}

export function publishMergeRequestTicketNote(
  repositoryDirectory: string,
  ticketReference: string,
  specDirectory: string,
  runBranchName: string,
): void {
  const ticketNotePath = join(specDirectory, "ticket-note.md");
  const ticketNoteBody = existsSync(ticketNotePath)
    ? readFileSync(ticketNotePath, "utf8").trim()
    : "A merge request has been opened for this ticket.";
  const mergeRequestUrl = lookupMergeRequestUrl(repositoryDirectory, runBranchName);
  const commentBody =
    ticketNoteBody + (mergeRequestUrl ? `\n\nMR: ${mergeRequestUrl}` : `\n\nBranch: ${runBranchName}`);
  commentTrackerTicket(repositoryDirectory, ticketReference, commentBody);
  console.log(`ticket: note posted to ${ticketReference}`);

  const transitionName = readTrackerConfig(repositoryDirectory).transitions?.onMergeRequestOpened;
  if (transitionName) {
    const transitioned = transitionTrackerTicket(repositoryDirectory, ticketReference, transitionName);
    if (transitioned) console.log(`ticket: ${ticketReference} transitioned to "${transitionName}"`);
  }
}
