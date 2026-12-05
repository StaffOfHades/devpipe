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
}

export const issueExtrasFileName = "issue-extras.md";

const maximumFullChildTickets = 9;
const maximumFullLinkedTickets = 9;
const maximumRecordedComments = 50;
const maximumRecordedTextCharacters = 10000;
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
function jiraRequest(apiPath: string, method: string, requestBody?: unknown): string {
  const jiraBaseUrl = process.env.JIRA_BASE_URL;
  const jiraEmail = process.env.JIRA_EMAIL;
  const jiraApiToken = process.env.JIRA_API_TOKEN;
  if (!jiraBaseUrl || !jiraEmail || !jiraApiToken) {
    throw new Error("Jira tracker requires JIRA_BASE_URL, JIRA_EMAIL, and JIRA_API_TOKEN env vars");
  }
  const curlArguments = [
    "-sf",
    "-u",
    `${jiraEmail}:${jiraApiToken}`,
    "-X",
    method,
    "-H",
    "Content-Type: application/json",
  ];
  if (requestBody !== undefined) curlArguments.push("-d", JSON.stringify(requestBody));
  curlArguments.push(`${jiraBaseUrl.replace(/\/$/, "")}${apiPath}`);
  return execFileSync("curl", curlArguments, { stdio: "pipe" }).toString();
}

function jiraBrowseUrl(ticketKey: string): string {
  return `${(process.env.JIRA_BASE_URL ?? "").replace(/\/$/, "")}/browse/${ticketKey}`;
}

export function fetchTrackerTicket(repositoryDirectory: string, ticketReference: string): TrackerTicket {
  const trackerConfig = readTrackerConfig(repositoryDirectory);

  if (trackerConfig.trackerType === "jira") {
    const issueJson = JSON.parse(
      jiraRequest(`/rest/api/2/issue/${ticketReference}?fields=summary,description`, "GET"),
    );
    return {
      trackerType: "jira",
      ticketReference: issueJson.key,
      url: jiraBrowseUrl(issueJson.key),
      title: issueJson.fields?.summary ?? "",
      body: issueJson.fields?.description ?? "",
    };
  }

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

export function trackerTicketMarkdown(trackerTicket: TrackerTicket): string {
  return (
    `# Ticket ${trackerTicket.ticketReference} — ${trackerTicket.title}\n\n` +
    `Tracker: ${trackerTicket.trackerType}\nURL: ${trackerTicket.url}\n\n${trackerTicket.body}\n`
  );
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
