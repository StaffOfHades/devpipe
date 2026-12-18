import { GithubForge } from "../forge/github.js";
import { rethrowRunInterruption } from "../platform/runInterruption.js";
import type { TrackerTicket } from "./tracker.js";
import { ForgeIssueTracker } from "./forgeIssueTracker.js";
import {
  announceUnfetchablePart,
  childTicketRelation,
  escapedForPattern,
  forgeMentionKeys,
  maximumRecordedComments,
  projectRelativeReference,
  readContextPart,
  readTrackerJson,
  ticketWithContext,
  type FetchedComment,
  type RelatedTicketCandidate,
} from "./ticketContext.js";

export class GithubTracker extends ForgeIssueTracker {
  constructor(private readonly repositoryDirectory: string) {
    super(new GithubForge(repositoryDirectory));
  }

  // The ticket itself stays the gate: its read failing twice throws. Every other part degrades
  // to a console line (specs/0030).
  override fetchTicket(ticketReference: string): TrackerTicket {
    return fetchGithubTicket(this.repositoryDirectory, ticketReference);
  }
}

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
