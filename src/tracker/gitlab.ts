import { GitlabForge, type GitlabIssueViewJson } from "../forge/gitlab.js";
import { ForgeIssueTracker } from "./forgeIssueTracker.js";
import {
  childTicketRelation,
  escapedForPattern,
  forgeMentionKeys,
  maximumRecordedComments,
  projectRelativeReference,
  type RelatedTicketCandidate,
  readContextPart,
  readTrackerJson,
  ticketWithContext,
} from "./ticketContext.js";
import type { TrackerTicket } from "./tracker.js";

export class GitlabTracker extends ForgeIssueTracker {
  constructor(private readonly repositoryDirectory: string) {
    super(new GitlabForge(repositoryDirectory));
  }

  // The ticket itself stays the gate: its read failing twice throws. Every other part degrades
  // to a console line (specs/0030).
  override fetchTicket(ticketReference: string): TrackerTicket {
    return fetchGitlabTicket(this.repositoryDirectory, ticketReference);
  }
}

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

// The hierarchy query's answer and GitLab's REST objects, as far as they are read.
interface GitlabWidgetJson {
  type?: string;
  description?: string | null;
  parent?: GitlabWorkItemJson | null;
  children?: { count?: number; nodes?: GitlabWorkItemJson[] };
}

interface GitlabWorkItemJson {
  iid?: string;
  title?: string;
  webUrl?: string;
  reference?: string;
  widgets?: GitlabWidgetJson[];
}

interface GitlabHierarchyResponseJson {
  data?: { project?: { workItems?: { nodes?: GitlabWorkItemJson[] } } | null };
}

interface GitlabNoteJson {
  id?: number;
  system?: boolean;
  body?: string;
  created_at?: string;
  author?: { username?: string };
}

interface GitlabRelatedJson {
  link_type?: string;
  web_url?: string;
  title?: string;
  description?: string | null;
}

function gitlabDescription(workItem: GitlabWorkItemJson): string {
  return (workItem.widgets ?? []).find((widget) => widget?.type === "DESCRIPTION")?.description ?? "";
}

function gitlabWorkItemCandidate(
  relation: string,
  workItem: GitlabWorkItemJson | null | undefined,
  ticketProjectPath: string,
): RelatedTicketCandidate | undefined {
  if (!workItem?.webUrl) return undefined;
  const fullReference = workItem.reference ?? gitlabCanonicalKey(workItem.webUrl);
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
  const issueJson = readTrackerJson<GitlabIssueViewJson>(
    "glab",
    ["issue", "view", ticketReference, "--output", "json"],
    repositoryDirectory,
  );
  const ticketUrl = issueJson.web_url;
  const baseTicket: TrackerTicket = {
    trackerType: "gitlab",
    ticketReference: `#${issueJson.iid}`,
    url: ticketUrl,
    title: issueJson.title,
    body: issueJson.description ?? "",
  };
  const ticketKey = gitlabCanonicalKey(ticketUrl);
  const ticketProjectPath = issueJson.references?.full?.replace(/#\d+$/, "") ?? ticketKey.replace(/#\d+$/, "");
  if (!ticketProjectPath || ticketKey === ticketUrl) return baseTicket;
  const ticketOrigin = new URL(ticketUrl).origin;
  const projectWebUrl = ticketUrl.slice(0, ticketUrl.indexOf("/-/"));
  const issueApiPath = `${gitlabProjectApiPath(ticketProjectPath)}/issues/${issueJson.iid}`;

  const notes =
    readContextPart("comments", () =>
      readTrackerJson<GitlabNoteJson[]>(
        "glab",
        ["api", `${issueApiPath}/notes?sort=desc&order_by=created_at&activity_filter=only_comments&per_page=${maximumRecordedComments}`],
        repositoryDirectory,
      ),
    ) ?? [];
  const fetchedComments = notes
    .filter((note) => note?.system !== true)
    .map((note) => ({
      author: note.author?.username ?? "",
      createdAt: note.created_at ?? "",
      body: note.body ?? "",
      url: `${ticketUrl}#note_${note.id}`,
    }));
  const issueLinks =
    readContextPart("issue links", () =>
      readTrackerJson<GitlabRelatedJson[]>("glab", ["api", `${issueApiPath}/links`], repositoryDirectory),
    ) ?? [];
  const closingMergeRequests =
    readContextPart("closing merge requests", () =>
      readTrackerJson<GitlabRelatedJson[]>("glab", ["api", `${issueApiPath}/closed_by`], repositoryDirectory),
    ) ?? [];
  // Free-tier instances and older GitLab answer without a hierarchy widget: absent, silently.
  const hierarchyResponse = readContextPart("parent and child tickets", () =>
    readTrackerJson<GitlabHierarchyResponseJson>(
      "glab",
      ["api", "graphql", "-f", `query=${gitlabHierarchyQuery}`, "-f", `fullPath=${ticketProjectPath}`, "-f", `iid=${issueJson.iid}`],
      repositoryDirectory,
    ),
  );
  const hierarchyWidget = (hierarchyResponse?.data?.project?.workItems?.nodes?.[0]?.widgets ?? []).find(
    (widget) => widget?.type === "HIERARCHY",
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
    const mentionUrl =
      mentionProjectPath === ticketProjectPath
        ? `${projectWebUrl}/-/issues/${mentionIid}`
        : `${ticketOrigin}/${mentionProjectPath}/-/issues/${mentionIid}`;
    return relatedCandidate("mentioned", mentionUrl, "");
  });

  const children = (hierarchyWidget?.children?.nodes ?? []).flatMap(
    (workItem) => gitlabWorkItemCandidate(childTicketRelation, workItem, ticketProjectPath) ?? [],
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
        ...issueLinks.flatMap((issueLink) =>
          relatedCandidate(issueLink.link_type ?? "relates_to", issueLink.web_url, issueLink.title ?? ""),
        ),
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
      const relatedJson = readTrackerJson<GitlabRelatedJson>(
        "glab",
        ["api", `${gitlabProjectApiPath(projectPath)}/${collection}/${iid}`],
        repositoryDirectory,
      );
      return { title: relatedJson.title ?? "", body: relatedJson.description ?? "" };
    },
    trackerRemoteLinks: [],
  });
}
