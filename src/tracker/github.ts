import { GithubForge, type GithubIssueViewJson, githubIssueViewFields } from "../forge/github.js";
import { childFailureOutput, keysOf } from "../platform/narrowing.js";
import { rethrowRunInterruption } from "../platform/runInterruption.js";
import { ForgeIssueTracker } from "./forgeIssueTracker.js";
import {
  announceUnfetchablePart,
  childTicketRelation,
  escapedForPattern,
  type FetchedComment,
  forgeMentionKeys,
  maximumRecordedComments,
  projectRelativeReference,
  type RelatedTicketCandidate,
  readContextPart,
  readTrackerJson,
  ticketWithContext,
} from "./ticketContext.js";
import type { TrackerTicket } from "./tracker.js";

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

// gh's issue relation fields and GitHub's REST issue objects, as far as they are read.
interface GithubRelatedNodeJson {
  url?: string;
  number?: number;
  title?: string;
  repository?: { nameWithOwner?: string; name?: string; owner?: { login?: string } };
}

interface GithubConnectionJson {
  nodes?: GithubRelatedNodeJson[];
  totalCount?: number;
}

interface GithubRelationFieldsJson {
  parent?: GithubRelatedNodeJson | null;
  subIssues?: GithubConnectionJson;
  blockedBy?: GithubConnectionJson;
  blocking?: GithubConnectionJson;
  closedByPullRequestsReferences?: GithubRelatedNodeJson[];
}

interface GithubCommentJson {
  user?: { login?: string } | null;
  created_at?: string;
  body?: string | null;
  html_url?: string;
}

const githubCommentPageSize = 100;

function isUnknownJsonFieldRejection(readError: unknown): boolean {
  return childFailureOutput(readError).standardError.includes("Unknown JSON field");
}

// owner/repo#N for an issue or pull request URL: one number space per repository.
function githubCanonicalKey(url: string): string | undefined {
  const urlMatch = /^https?:\/\/[^/]+\/([^/]+\/[^/]+)\/(?:issues|pull)\/(\d+)/.exec(url);
  return urlMatch ? `${urlMatch[1]}#${urlMatch[2]}` : undefined;
}

// Older gh releases reject the newer --json fields outright (AC8e). One field at a time then
// costs only the parts that release lacks; a rejection is deterministic, so it is not retried.
function githubRelationFields(repositoryDirectory: string, ticketUrl: string): GithubRelationFieldsJson {
  const relationFields = keysOf(githubRelationParts);
  const readFields = (requestedFields: GithubRelationField[]) =>
    readTrackerJson<GithubRelationFieldsJson>(
      "gh",
      ["issue", "view", ticketUrl, "--json", requestedFields.join(",")],
      repositoryDirectory,
      isUnknownJsonFieldRejection,
    );
  try {
    return readFields(relationFields);
  } catch (relationsError) {
    rethrowRunInterruption(relationsError, "issue fetch");
    const fieldValues: GithubRelationFieldsJson = {};
    for (const relationField of relationFields) {
      if (!isUnknownJsonFieldRejection(relationsError)) {
        announceUnfetchablePart(githubRelationParts[relationField]);
        continue;
      }
      Object.assign(
        fieldValues,
        readContextPart(githubRelationParts[relationField], () => readFields([relationField])),
      );
    }
    return fieldValues;
  }
}

// gh's comment export carries no total and an undocumented page cap, so the newest 50 come from
// REST pages located by the issue's comment count — at most two pages.
function githubComments(repositoryDirectory: string, issueApiPath: string): { fetchedComments: FetchedComment[]; commentTotal: number } {
  const commentTotal = Number(readTrackerJson<{ comments?: number }>("gh", ["api", issueApiPath], repositoryDirectory).comments ?? 0);
  const firstWantedIndex = Math.max(0, commentTotal - maximumRecordedComments);
  const fetchedComments: FetchedComment[] = [];
  for (let page = Math.floor(firstWantedIndex / githubCommentPageSize) + 1; (page - 1) * githubCommentPageSize < commentTotal; page++) {
    const pageComments = readTrackerJson<GithubCommentJson[]>(
      "gh",
      ["api", `${issueApiPath}/comments?per_page=${githubCommentPageSize}&page=${page}`],
      repositoryDirectory,
    );
    pageComments.forEach((comment, commentIndex) => {
      if ((page - 1) * githubCommentPageSize + commentIndex < firstWantedIndex) return;
      fetchedComments.push({
        author: comment.user?.login ?? "",
        createdAt: comment.created_at ?? "",
        body: comment.body ?? "",
        url: comment.html_url ?? "",
      });
    });
    if (pageComments.length < githubCommentPageSize) break;
  }
  return { fetchedComments, commentTotal };
}

function fetchGithubTicket(repositoryDirectory: string, ticketReference: string): TrackerTicket {
  const issueJson = readTrackerJson<GithubIssueViewJson>(
    "gh",
    ["issue", "view", ticketReference, "--json", githubIssueViewFields],
    repositoryDirectory,
  );
  const ticketUrl = issueJson.url;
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

  const candidateOf = (
    relation: string,
    node: GithubRelatedNodeJson | null | undefined,
    pathKind: "issues" | "pull",
  ): RelatedTicketCandidate | undefined => {
    if (!node) return undefined;
    const repositoryOwner = node.repository?.owner?.login;
    const nodeRepository = node.repository?.nameWithOwner ?? (repositoryOwner ? `${repositoryOwner}/${node.repository?.name}` : undefined);
    const url = node.url ?? (nodeRepository && node.number ? `${ticketOrigin}/${nodeRepository}/${pathKind}/${node.number}` : undefined);
    const canonicalKey = url && githubCanonicalKey(url);
    if (!url || !canonicalKey) return undefined;
    return { relation, canonicalKey, reference: projectRelativeReference(canonicalKey, ticketRepository), url, title: node.title };
  };
  const candidatesOf = (relation: string, nodes: GithubRelatedNodeJson[] | undefined, pathKind: "issues" | "pull") =>
    (nodes ?? []).flatMap((node) => candidateOf(relation, node, pathKind) ?? []);
  const connectionNodes = (connection: GithubConnectionJson | undefined) => connection?.nodes ?? [];
  const unlistedCount = (connection: GithubConnectionJson | undefined) =>
    Math.max(0, (connection?.totalCount ?? 0) - connectionNodes(connection).length);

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
    parent: candidateOf("parent", relationFields.parent, "issues"),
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
      const relatedJson = readTrackerJson<Partial<GithubIssueViewJson>>(
        "gh",
        [viewCommand, "view", candidate.url, "--json", githubIssueViewFields],
        repositoryDirectory,
      );
      return { title: relatedJson.title ?? "", body: relatedJson.body ?? "" };
    },
    trackerRemoteLinks: [],
  });
}
