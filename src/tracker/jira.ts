import { runForgeCommand } from "../forge/forgeCommand.js";
import {
  childTicketRelation,
  type FetchedComment,
  maximumRecordedComments,
  type RelatedTicketCandidate,
  readContextPart,
  readTrackerWithRetry,
  runTrackerRead,
  TrackerReadAbsentError,
  ticketWithContext,
} from "./ticketContext.js";
import type { Tracker, TrackerConfig, TrackerTicket } from "./tracker.js";

export class JiraTracker implements Tracker {
  readonly trackerType = "jira";

  constructor(private readonly trackerConfig: TrackerConfig) {}

  private request(apiPath: string, method: string, requestBody?: unknown): string {
    const { jiraBaseUrl, jiraCredentials } = jiraConnection();
    const curlArguments = ["-sf", "-u", jiraCredentials, "-X", method, "-H", "Content-Type: application/json"];
    if (requestBody !== undefined) curlArguments.push("-d", JSON.stringify(requestBody));
    curlArguments.push(`${jiraBaseUrl}${apiPath}`);
    return runForgeCommand("curl", curlArguments);
  }

  // The ticket itself stays the gate: its read failing twice throws. Every other part degrades
  // to a console line (specs/0030).
  fetchTicket(ticketReference: string): TrackerTicket {
    return fetchJiraTicket(ticketReference);
  }

  createTicket(title: string, body: string): TrackerTicket {
    if (!this.trackerConfig.projectKey) {
      throw new Error("Jira tracker requires a projectKey in .devpipe.json tracker config");
    }
    const createdJson: JiraIssueJson = JSON.parse(
      this.request("/rest/api/2/issue", "POST", {
        fields: {
          project: { key: this.trackerConfig.projectKey },
          summary: title,
          description: body,
          issuetype: { name: this.trackerConfig.issueType ?? "Task" },
        },
      }),
    );
    return { trackerType: this.trackerType, ticketReference: createdJson.key, url: jiraBrowseUrl(createdJson.key), title, body };
  }

  commentOnTicket(ticketReference: string, commentBody: string): void {
    this.request(`/rest/api/2/issue/${ticketReference}/comment`, "POST", { body: commentBody });
  }

  transitionTicket(ticketReference: string, transitionName: string): boolean {
    const transitionsJson: { transitions?: { id: string; name: string }[] } = JSON.parse(
      this.request(`/rest/api/2/issue/${ticketReference}/transitions`, "GET"),
    );
    const matchedTransition = (transitionsJson.transitions ?? []).find(
      (candidate) => candidate.name.toLowerCase() === transitionName.toLowerCase(),
    );
    if (!matchedTransition) {
      console.log(`ticket: no transition named "${transitionName}" available on ${ticketReference} — skipping`);
      return false;
    }
    this.request(`/rest/api/2/issue/${ticketReference}/transitions`, "POST", { transition: { id: matchedTransition.id } });
    return true;
  }

  linkTickets(ticketReference: string, relatedTicketReference: string): void {
    this.request("/rest/api/2/issueLink", "POST", {
      type: { name: "Relates" },
      inwardIssue: { key: ticketReference },
      outwardIssue: { key: relatedTicketReference },
    });
  }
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

function jiraBrowseUrl(ticketKey: string): string {
  return `${(process.env.JIRA_BASE_URL ?? "").replace(/\/$/, "")}/browse/${ticketKey}`;
}

// Jira REST v2 objects, as far as they are read. An issue object always names its key.
interface JiraIssueJson {
  key: string;
  fields?: {
    summary?: string;
    description?: string | null;
    comment?: JiraCommentPageJson;
    issuelinks?: JiraIssueLinkJson[];
    parent?: JiraIssueJson;
    subtasks?: JiraIssueJson[];
  };
}

interface JiraCommentJson {
  id?: string;
  author?: { displayName?: string };
  created?: string;
  body?: string;
}

interface JiraCommentPageJson {
  total?: number;
  comments?: JiraCommentJson[];
}

interface JiraIssueLinkJson {
  type?: { name?: string; inward?: string; outward?: string };
  inwardIssue?: Partial<JiraIssueJson>;
  outwardIssue?: Partial<JiraIssueJson>;
}

interface JiraSearchJson {
  issues?: JiraIssueJson[];
  total?: number;
}

interface JiraRemoteLinkJson {
  object?: { url?: string; title?: string };
}

// Status-aware twin of JiraTracker.request for the context reads (solution hybrid): `-f` folds a 404
// (absent: no remote links, a key-shaped word that names no issue) and a 5xx into one exit code.
// Response: as for readTrackerJson, the caller's unchecked declaration of the answer.
function jiraContextRead<Response>(apiPath: string): Response {
  const { jiraBaseUrl, jiraCredentials } = jiraConnection();
  return readTrackerWithRetry((): Response => {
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
function jiraComments(
  issueKey: string,
  embeddedCommentPage: JiraCommentPageJson | undefined,
): { fetchedComments: FetchedComment[]; commentTotal: number } {
  const commentTotal = Number(embeddedCommentPage?.total ?? 0);
  const commentOf = (comment: JiraCommentJson): FetchedComment => ({
    author: comment.author?.displayName ?? "",
    createdAt: comment.created ?? "",
    body: comment.body ?? "",
    url: `${jiraBrowseUrl(issueKey)}?focusedCommentId=${comment.id}`,
  });
  const embeddedComments = embeddedCommentPage?.comments ?? [];
  if (embeddedComments.length >= commentTotal) return { fetchedComments: embeddedComments.map(commentOf), commentTotal };
  const fetchedComments: FetchedComment[] = [];
  for (let startAt = Math.max(0, commentTotal - maximumRecordedComments); startAt < commentTotal; ) {
    const pageComments =
      jiraContextRead<JiraCommentPageJson>(
        `/rest/api/2/issue/${issueKey}/comment?startAt=${startAt}&maxResults=${maximumRecordedComments}&orderBy=created`,
      ).comments ?? [];
    if (pageComments.length === 0) break;
    fetchedComments.push(...pageComments.map(commentOf));
    startAt += pageComments.length;
  }
  return { fetchedComments, commentTotal };
}

// Jira Cloud moved JQL search to /search/jql; Server and Data Center keep /search.
function jiraChildSearch(issueKey: string): { issues: JiraIssueJson[]; total: number } {
  const searchQuery = `jql=${encodeURIComponent(`parent = ${issueKey}`)}&fields=summary,description&maxResults=100`;
  let searchResponse: JiraSearchJson;
  try {
    searchResponse = jiraContextRead(`/rest/api/2/search/jql?${searchQuery}`);
  } catch (searchError) {
    if (!(searchError instanceof TrackerReadAbsentError)) throw searchError;
    searchResponse = jiraContextRead(`/rest/api/2/search?${searchQuery}`);
  }
  const issues = searchResponse.issues ?? [];
  return { issues, total: Number(searchResponse.total ?? issues.length) };
}

// Any project's key is a mention: each is probed alone, and a 404 is silent, so `UTF-8` costs
// one request and no noise (a JQL `key in (…)` fails outright on one unknown key).
const jiraKeyPattern = /(?<![\w-])([A-Z][A-Z0-9_]+-\d+)(?![\w-])/g;

function fetchJiraTicket(ticketReference: string): TrackerTicket {
  const { jiraBaseUrl, jiraCredentials } = jiraConnection();
  const issueApiUrl = `${jiraBaseUrl}/rest/api/2/issue/${ticketReference}?fields=summary,description,comment,issuelinks,parent,subtasks`;
  const issueJson = readTrackerWithRetry(
    (): JiraIssueJson => JSON.parse(runTrackerRead("curl", ["-sf", "-u", jiraCredentials, issueApiUrl])),
  );
  const ticketKey = issueJson.key;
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
  const remoteLinks =
    readContextPart("remote links", () => jiraContextRead<JiraRemoteLinkJson[]>(`/rest/api/2/issue/${ticketKey}/remotelink`)) ?? [];

  const candidateOf = (relation: string, issueKey: string, title?: string, body?: string): RelatedTicketCandidate => ({
    relation,
    canonicalKey: issueKey,
    reference: issueKey,
    url: jiraBrowseUrl(issueKey),
    title,
    body,
  });
  const searchedChildren = new Map((childSearch?.issues ?? []).map((childIssue) => [childIssue.key, childIssue]));
  const subtaskKeys = (issueFields.subtasks ?? []).map((subtask) => subtask.key);
  const childOf = (childKey: string, fallbackTitle?: string): RelatedTicketCandidate => {
    const searchedChild = searchedChildren.get(childKey);
    return searchedChild
      ? candidateOf(childTicketRelation, childKey, searchedChild.fields?.summary ?? "", searchedChild.fields?.description ?? "")
      : candidateOf(childTicketRelation, childKey, fallbackTitle);
  };
  const children = [
    ...(issueFields.subtasks ?? []).map((subtask) => childOf(subtask.key, subtask.fields?.summary)),
    ...[...searchedChildren.keys()].filter((childKey) => !subtaskKeys.includes(childKey)).map((childKey) => childOf(childKey)),
  ];
  const unsearchedSubtaskCount = subtaskKeys.filter((subtaskKey) => !searchedChildren.has(subtaskKey)).length;

  const issueLinkCandidates = (issueFields.issuelinks ?? []).flatMap((issueLink) => {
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
      const relatedJson = jiraContextRead<Partial<JiraIssueJson>>(`/rest/api/2/issue/${candidate.canonicalKey}?fields=summary,description`);
      return { title: relatedJson.fields?.summary ?? "", body: relatedJson.fields?.description ?? "" };
    },
    trackerRemoteLinks: remoteLinks.flatMap((remoteLink) =>
      remoteLink?.object?.url ? [{ url: remoteLink.object.url, title: remoteLink.object.title || undefined }] : [],
    ),
  });
}
