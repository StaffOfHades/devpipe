import { execFileSync } from "node:child_process";
import { plainOutputEnvironment } from "../forge/forgeCommand.js";
import { rethrowRunInterruption } from "../platform/runInterruption.js";
import type { ContextTicket, ReferencedTicket, RemoteLink, TicketContext, TrackerTicket } from "./tracker.js";

// What every tracker's ticket read shares (specs/0030): the retried reads, the candidates a
// tracker hands over, and the one assembly that applies the caps. A tracker gathers; this file
// decides what is recorded.

export const childTicketRelation = "child";

export const maximumFullChildTickets = 9;
export const maximumFullLinkedTickets = 9;
export const maximumRecordedComments = 50;
export const maximumRecordedRemoteLinks = 20;
export const maximumRecordedTextCharacters = 10000;
const trackerReadTimeoutMilliseconds = 30_000;
const trackerReadRetryDelayMilliseconds = 1_000;
const trackerReadOutputLimitBytes = 64 * 1024 * 1024;

// A read the tracker answered with "no such thing" (a Jira 404): the part is absent — no retry,
// no console line. A free-tier gap or a key-shaped word that names no issue looks like this.
export class TrackerReadAbsentError extends Error {}

function blockingPause(milliseconds: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
}

// Every tracker read gets one retry after a pause. An interrupt is never retried: Ctrl+C killed
// the child, and asking again would outlive the user's stop (AC8b).
export function readTrackerWithRetry<ReadResult>(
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

export function runTrackerRead(command: string, commandArguments: string[], workingDirectory?: string): string {
  return execFileSync(command, commandArguments, {
    cwd: workingDirectory,
    stdio: "pipe",
    env: plainOutputEnvironment(),
    timeout: trackerReadTimeoutMilliseconds,
    maxBuffer: trackerReadOutputLimitBytes,
  }).toString();
}

// Response is the caller's declaration of what the tracker answers, checked by nothing: declare
// every field the read does not gate on as optional, so its absence is handled where it is read.
export function readTrackerJson<Response>(
  command: string,
  commandArguments: string[],
  workingDirectory: string,
  isPermanentFailure?: (readError: unknown) => boolean,
): Response {
  return readTrackerWithRetry(() => JSON.parse(runTrackerRead(command, commandArguments, workingDirectory)), isPermanentFailure);
}

export function announceUnfetchablePart(partName: string): void {
  console.log(`issue: ${partName} not fetchable — continuing without it`);
}

export function readContextPart<PartResult>(partName: string, read: () => PartResult): PartResult | undefined {
  try {
    return read();
  } catch (partError) {
    rethrowRunInterruption(partError, "issue fetch");
    if (!(partError instanceof TrackerReadAbsentError)) announceUnfetchablePart(partName);
    return undefined;
  }
}


export interface FetchedComment {
  author: string;
  createdAt: string;
  body: string;
  url: string;
}

export interface RelatedTicketCandidate {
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

export function escapedForPattern(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
}

// `#N` (the ticket's own project), `path#N` (another project) and the forge's issue URLs.
// `&#N;` entities, `page#3` anchors and URL fragments are not references.
const forgeReferencePattern = /(?<![\w./&-])(?:([\w.-]+(?:\/[\w.-]+)+)#(\d+)|#(\d+))(?!\w)/g;

export function forgeMentionKeys(texts: string[], ticketProjectPath: string, issueUrlPattern: RegExp): string[] {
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

export function projectRelativeReference(canonicalKey: string, ticketProjectPath: string): string {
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

export function ticketWithContext(baseTicket: TrackerTicket, gathered: GatheredTicketContext): TrackerTicket {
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
