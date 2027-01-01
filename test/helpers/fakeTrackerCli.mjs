// Fake gh, glab and curl for the ticket-context tests (specs/0030). Each fake answers the way the
// real tool does for every route the implementation may reasonably take (gh issue view --json,
// gh api REST, glab api, Jira REST v2 through curl), so the tests pin behavior, not call shape.
// Every call is appended to a log; failures are injected per call target from the fixture.
import { appendFileSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const helperModuleUrl = import.meta.url;

export function installFakeTrackerClis(fixture) {
  const binDirectory = mkdtempSync(join(tmpdir(), "devpipe-fake-tracker-"));
  const fixturePath = join(binDirectory, "fixture.json");
  const callLogPath = join(binDirectory, "calls.jsonl");
  const statePath = join(binDirectory, "state.json");
  writeFileSync(fixturePath, JSON.stringify(fixture));
  writeFileSync(statePath, "{}");
  for (const cliName of ["gh", "glab", "curl"]) {
    writeFileSync(
      join(binDirectory, cliName),
      `#!${process.execPath}\nimport { runFakeTrackerCli } from ${JSON.stringify(helperModuleUrl)};\n` +
        `await runFakeTrackerCli(${JSON.stringify(cliName)}, process.argv.slice(2));\n`,
      { mode: 0o755 },
    );
  }
  const savedEnvironment = {
    PATH: process.env.PATH,
    FAKE_TRACKER_FIXTURE: process.env.FAKE_TRACKER_FIXTURE,
    FAKE_TRACKER_CALL_LOG: process.env.FAKE_TRACKER_CALL_LOG,
    FAKE_TRACKER_STATE: process.env.FAKE_TRACKER_STATE,
  };
  const fakeEnvironment = {
    PATH: `${binDirectory}:${process.env.PATH}`,
    FAKE_TRACKER_FIXTURE: fixturePath,
    FAKE_TRACKER_CALL_LOG: callLogPath,
    FAKE_TRACKER_STATE: statePath,
  };
  Object.assign(process.env, fakeEnvironment);
  return {
    binDirectory,
    fakeEnvironment,
    calls() {
      if (!existsSync(callLogPath)) return [];
      return readFileSync(callLogPath, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line));
    },
    restore() {
      for (const [name, value] of Object.entries(savedEnvironment)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    },
  };
}

export function trackerRepository(trackerSetting) {
  const repositoryDirectory = mkdtempSync(join(tmpdir(), "devpipe-ticket-context-repo-"));
  writeFileSync(join(repositoryDirectory, ".devpipe.json"), JSON.stringify({ tracker: trackerSetting }));
  return repositoryDirectory;
}

// Collects console.log and console.error lines while the callback runs (sync or async).
export async function captureConsoleLines(callback) {
  const capturedLines = [];
  const originalLog = console.log;
  const originalError = console.error;
  console.log = (...parts) => capturedLines.push(parts.join(" "));
  console.error = (...parts) => capturedLines.push(parts.join(" "));
  try {
    const result = await callback();
    return { result, capturedLines };
  } catch (error) {
    error.capturedLines = capturedLines;
    throw error;
  } finally {
    console.log = originalLog;
    console.error = originalError;
  }
}

export const failureLinePattern = /^issue: .* not fetchable — continuing without it$/;

export function failureLines(capturedLines) {
  return capturedLines.flatMap((line) => line.split("\n")).filter((line) => failureLinePattern.test(line));
}

// The text under `## <heading>` up to the next `## ` heading; undefined when the heading is absent.
export function markdownSection(markdownText, heading) {
  const lines = markdownText.split("\n");
  const startIndex = lines.findIndex((line) => line.trim() === `## ${heading}`);
  if (startIndex === -1) return undefined;
  const nextHeadingOffset = lines.slice(startIndex + 1).findIndex((line) => line.startsWith("## "));
  const endIndex = nextHeadingOffset === -1 ? lines.length : startIndex + 1 + nextHeadingOffset;
  return lines.slice(startIndex + 1, endIndex).join("\n");
}

export function countOccurrences(text, fragment) {
  return text.split(fragment).length - 1;
}

// ---------------------------------------------------------------- fake CLI side

export async function runFakeTrackerCli(cliName, cliArguments) {
  const fixture = JSON.parse(readFileSync(process.env.FAKE_TRACKER_FIXTURE, "utf8"));
  appendFileSync(process.env.FAKE_TRACKER_CALL_LOG, JSON.stringify({ cli: cliName, args: cliArguments }) + "\n");
  try {
    if (cliName === "gh") return await finish(fakeGh(fixture, cliArguments));
    if (cliName === "glab") return await finish(fakeGlab(fixture, cliArguments));
    return await finish(fakeCurl(fixture, cliArguments));
  } catch (error) {
    if (error instanceof FakeExit) return await finish(error.outcome);
    throw error;
  }
}

class FakeExit extends Error {
  constructor(outcome) {
    super("fake exit");
    this.outcome = outcome;
  }
}

async function finish(outcome) {
  if (outcome.interrupt) {
    process.kill(process.pid, "SIGINT");
    await new Promise((resolve) => setTimeout(resolve, 5000));
  }
  if (outcome.stdout) process.stdout.write(outcome.stdout);
  if (outcome.stderr) process.stderr.write(outcome.stderr);
  process.exitCode = outcome.exitCode ?? 0;
}

function failWith(stderr, exitCode = 1) {
  throw new FakeExit({ stderr: stderr.endsWith("\n") ? stderr : stderr + "\n", exitCode });
}

// A fixture failure is { cli, target (regex source), times (-1 = always), kind: error | interrupt | status, status }.
function injectedFailure(fixture, cliName, callTarget) {
  const failures = fixture.failures ?? [];
  const state = JSON.parse(readFileSync(process.env.FAKE_TRACKER_STATE, "utf8"));
  for (const [failureIndex, failure] of failures.entries()) {
    if (failure.cli !== cliName || !new RegExp(failure.target).test(callTarget)) continue;
    const usedCount = state[failureIndex] ?? 0;
    if (failure.times !== -1 && usedCount >= failure.times) continue;
    state[failureIndex] = usedCount + 1;
    writeFileSync(process.env.FAKE_TRACKER_STATE, JSON.stringify(state));
    return failure;
  }
  return undefined;
}

function applyInjectedFailure(failure) {
  if (!failure) return;
  if (failure.kind === "interrupt") throw new FakeExit({ interrupt: true });
  if (failure.kind === "error") failWith("error connecting to api.github.com\ncheck your internet connection", 1);
}

function takeOption(argumentList, ...optionNames) {
  for (const optionName of optionNames) {
    const optionIndex = argumentList.indexOf(optionName);
    if (optionIndex !== -1) return argumentList.splice(optionIndex, 2)[1];
    const inlineIndex = argumentList.findIndex((argument) => argument.startsWith(`${optionName}=`));
    if (inlineIndex !== -1) return argumentList.splice(inlineIndex, 1)[0].slice(optionName.length + 1);
  }
  return undefined;
}

function takeAllOptions(argumentList, ...optionNames) {
  const values = [];
  for (let value = takeOption(argumentList, ...optionNames); value !== undefined; value = takeOption(argumentList, ...optionNames)) {
    values.push(value);
  }
  return values;
}

function takeFlag(argumentList, ...flagNames) {
  let present = false;
  for (const flagName of flagNames) {
    const flagIndex = argumentList.indexOf(flagName);
    if (flagIndex !== -1) {
      argumentList.splice(flagIndex, 1);
      present = true;
    }
  }
  return present;
}

function pageOf(items, parameters, defaultPerPage, paginateAll) {
  if (paginateAll) return items;
  const perPage = Math.min(Number(parameters.per_page ?? defaultPerPage), 100);
  const page = Number(parameters.page ?? 1);
  return items.slice((page - 1) * perPage, page * perPage);
}

function splitPathAndQuery(pathWithQuery) {
  const [pathPart, queryPart = ""] = pathWithQuery.split("?");
  return { path: pathPart.replace(/^\/+/, ""), parameters: Object.fromEntries(new URLSearchParams(queryPart)) };
}

function fieldParameters(fieldValues) {
  return Object.fromEntries(
    fieldValues.map((fieldValue) => {
      const separatorIndex = fieldValue.indexOf("=");
      return [fieldValue.slice(0, separatorIndex), fieldValue.slice(separatorIndex + 1)];
    }),
  );
}

// ---------------------------------------------------------------- gh

const ghIssueJsonFields = [
  "assignees",
  "author",
  "blockedBy",
  "blocking",
  "body",
  "closed",
  "closedAt",
  "closedByPullRequestsReferences",
  "comments",
  "createdAt",
  "id",
  "isPinned",
  "issueType",
  "labels",
  "milestone",
  "number",
  "parent",
  "projectCards",
  "projectItems",
  "reactionGroups",
  "state",
  "stateReason",
  "subIssues",
  "subIssuesSummary",
  "title",
  "updatedAt",
  "url",
];

function ghQualifiedKey(fixture, reference, repositoryOption) {
  const urlMatch = /github\.com\/([^/]+\/[^/]+)\/(?:issues|pull)\/(\d+)/.exec(reference);
  if (urlMatch) return `${urlMatch[1]}#${urlMatch[2]}`;
  const qualifiedMatch = /^([^/#\s]+\/[^/#\s]+)#(\d+)$/.exec(reference);
  if (qualifiedMatch) return `${qualifiedMatch[1]}#${qualifiedMatch[2]}`;
  return `${repositoryOption ?? fixture.github.repository}#${reference.replace(/^#/, "")}`;
}

function ghRepositoryAndNumber(qualifiedKey) {
  const [repository, number] = qualifiedKey.split("#");
  return { repository, number: Number(number) };
}

function ghIssueUrl(qualifiedKey) {
  const { repository, number } = ghRepositoryAndNumber(qualifiedKey);
  return `https://github.com/${repository}/issues/${number}`;
}

function ghIssueRecord(fixture, qualifiedKey) {
  const issue = fixture.github.issues[qualifiedKey];
  if (!issue) return undefined;
  return { ...issue, number: ghRepositoryAndNumber(qualifiedKey).number, url: ghIssueUrl(qualifiedKey) };
}

function ghIssueStub(fixture, qualifiedKey) {
  const { repository, number } = ghRepositoryAndNumber(qualifiedKey);
  const [ownerLogin, repositoryName] = repository.split("/");
  return {
    id: `I_${number}`,
    number,
    title: fixture.github.issues[qualifiedKey]?.title ?? `Issue ${number}`,
    url: ghIssueUrl(qualifiedKey),
    state: "OPEN",
    repository: { name: repositoryName, nameWithOwner: repository, owner: { login: ownerLogin } },
  };
}

function ghCommentUrl(qualifiedKey, comment) {
  return `${ghIssueUrl(qualifiedKey)}#issuecomment-${comment.id}`;
}

function ghConnection(fixture, qualifiedKeys = [], totalCount) {
  return { nodes: qualifiedKeys.map((key) => ghIssueStub(fixture, key)), totalCount: totalCount ?? qualifiedKeys.length };
}

function ghIssueJson(fixture, qualifiedKey) {
  const issue = ghIssueRecord(fixture, qualifiedKey);
  const subIssuesTotal = issue.subIssuesTotal ?? (issue.subIssues ?? []).length;
  return {
    number: issue.number,
    title: issue.title,
    body: issue.body ?? "",
    url: issue.url,
    state: "OPEN",
    comments: (issue.comments ?? []).map((comment) => ({
      id: `IC_${comment.id}`,
      author: { login: comment.author },
      authorAssociation: "MEMBER",
      body: comment.body,
      createdAt: comment.createdAt,
      includesCreatedEdit: false,
      isMinimized: false,
      minimizedReason: "",
      reactionGroups: [],
      url: ghCommentUrl(qualifiedKey, comment),
      viewerDidAuthor: false,
    })),
    parent: issue.parent ? ghIssueStub(fixture, issue.parent) : null,
    subIssues: ghConnection(fixture, issue.subIssues, subIssuesTotal),
    subIssuesSummary: { total: subIssuesTotal, completed: 0, percentCompleted: 0 },
    blockedBy: ghConnection(fixture, issue.blockedBy),
    blocking: ghConnection(fixture, issue.blocking),
    closedByPullRequestsReferences: (issue.closedBy ?? []).map((pullRequestKey) => {
      const { repository, number } = ghRepositoryAndNumber(pullRequestKey);
      const [ownerLogin, repositoryName] = repository.split("/");
      return {
        id: `PR_${number}`,
        number,
        url: `https://github.com/${repository}/pull/${number}`,
        repository: { id: "R_1", name: repositoryName, owner: { id: "O_1", login: ownerLogin } },
      };
    }),
    author: { login: "reporter" },
    createdAt: "2026-10-01T09:00:00Z",
    labels: [],
    assignees: [],
  };
}

function ghRestIssue(fixture, qualifiedKey) {
  const issue = ghIssueRecord(fixture, qualifiedKey);
  const { repository, number } = ghRepositoryAndNumber(qualifiedKey);
  const subIssuesTotal = issue.subIssuesTotal ?? (issue.subIssues ?? []).length;
  return {
    number,
    title: issue.title,
    body: issue.body ?? "",
    html_url: issue.url,
    url: `https://api.github.com/repos/${repository}/issues/${number}`,
    state: "open",
    user: { login: "reporter" },
    comments: issue.restCommentCount ?? (issue.comments ?? []).length,
    sub_issues_summary: { total: subIssuesTotal, completed: 0, percent_completed: 0 },
    parent_issue_url: issue.parent ? ghRestIssueApiUrl(issue.parent) : null,
    issue_dependencies_summary: {
      blocked_by: (issue.blockedBy ?? []).length,
      total_blocked_by: (issue.blockedBy ?? []).length,
      blocking: (issue.blocking ?? []).length,
      total_blocking: (issue.blocking ?? []).length,
    },
  };
}

function ghRestIssueApiUrl(qualifiedKey) {
  const { repository, number } = ghRepositoryAndNumber(qualifiedKey);
  return `https://api.github.com/repos/${repository}/issues/${number}`;
}

function ghRestIssueOrStub(fixture, qualifiedKey) {
  if (fixture.github.issues[qualifiedKey]) return ghRestIssue(fixture, qualifiedKey);
  const stub = ghIssueStub(fixture, qualifiedKey);
  return { number: stub.number, title: stub.title, body: "", html_url: stub.url, state: "open" };
}

function selectJsonFields(fullObject, requestedFields, fixture) {
  const unsupportedFields = fixture.github.unsupportedJsonFields ?? [];
  const availableFields = ghIssueJsonFields.filter((field) => !unsupportedFields.includes(field));
  const selected = {};
  for (const field of requestedFields) {
    if (!availableFields.includes(field)) {
      failWith(`Unknown JSON field: "${field}"\nAvailable fields:\n  ${availableFields.join("\n  ")}`);
    }
    selected[field] = fullObject[field] ?? null;
  }
  return selected;
}

function fakeGh(fixture, cliArguments) {
  const argumentList = [...cliArguments];
  const [command, subcommand] = argumentList;
  if (command === "issue" && subcommand === "view") {
    argumentList.splice(0, 2);
    const repositoryOption = takeOption(argumentList, "-R", "--repo");
    const jsonFields = takeOption(argumentList, "--json");
    const reference = argumentList.find((argument) => !argument.startsWith("-"));
    const qualifiedKey = ghQualifiedKey(fixture, reference, repositoryOption);
    applyInjectedFailure(injectedFailure(fixture, "gh", `issue:${qualifiedKey}`));
    if (!fixture.github.issues[qualifiedKey]) {
      failWith(
        `GraphQL: Could not resolve to an issue or pull request with the number of ${ghRepositoryAndNumber(qualifiedKey).number}. (repository.issue)`,
      );
    }
    if (!jsonFields) failWith("fake gh: issue view without --json is not supported");
    return { stdout: JSON.stringify(selectJsonFields(ghIssueJson(fixture, qualifiedKey), jsonFields.split(","), fixture)) };
  }
  if (command === "pr" && subcommand === "view") {
    argumentList.splice(0, 2);
    const repositoryOption = takeOption(argumentList, "-R", "--repo");
    const jsonFields = takeOption(argumentList, "--json") ?? "number,title,body,url";
    const reference = argumentList.find((argument) => !argument.startsWith("-"));
    const qualifiedKey = ghQualifiedKey(fixture, reference, repositoryOption);
    applyInjectedFailure(injectedFailure(fixture, "gh", `pr:${qualifiedKey}`));
    const pullRequest = fixture.github.pullRequests?.[qualifiedKey];
    if (!pullRequest)
      failWith(`GraphQL: Could not resolve to a PullRequest with the number of ${ghRepositoryAndNumber(qualifiedKey).number}.`);
    const { repository, number } = ghRepositoryAndNumber(qualifiedKey);
    const fullPullRequest = {
      number,
      title: pullRequest.title,
      body: pullRequest.body,
      url: `https://github.com/${repository}/pull/${number}`,
      state: "MERGED",
    };
    return { stdout: JSON.stringify(Object.fromEntries(jsonFields.split(",").map((field) => [field, fullPullRequest[field] ?? null]))) };
  }
  if (command === "api") return fakeGhApi(fixture, argumentList.slice(1));
  failWith(`fake gh: unsupported command: ${cliArguments.join(" ")}`);
}

function fakeGhApi(fixture, apiArguments) {
  const argumentList = [...apiArguments];
  const paginateAll = takeFlag(argumentList, "--paginate");
  takeFlag(argumentList, "--slurp", "-i", "--include", "--silent");
  takeAllOptions(argumentList, "-H", "--header");
  const method = takeOption(argumentList, "-X", "--method") ?? "GET";
  if (takeOption(argumentList, "-q", "--jq") !== undefined) failWith("fake gh: --jq is not supported; parse the JSON in code");
  const fieldValues = [...takeAllOptions(argumentList, "-f", "--raw-field"), ...takeAllOptions(argumentList, "-F", "--field")];
  const endpoint = argumentList.find((argument) => !argument.startsWith("-"));
  if (endpoint === "graphql") failWith("fake gh: graphql is not part of the decided GitHub design");
  const { path, parameters: queryParameters } = splitPathAndQuery(endpoint.replace("{owner}/{repo}", fixture.github.repository));
  const parameters = { ...queryParameters, ...fieldParameters(fieldValues) };
  applyInjectedFailure(injectedFailure(fixture, "gh", `api:${path}`));
  if (method !== "GET") failWith(`fake gh: api ${method} is a write; tracker reads only`);
  const issueRouteMatch = /^repos\/([^/]+\/[^/]+)\/(issues|pulls)\/(\d+)(?:\/(.+))?$/.exec(path);
  if (!issueRouteMatch) failWith(`gh: Not Found (HTTP 404)`);
  const [, repository, collection, number, subresource] = issueRouteMatch;
  const qualifiedKey = `${repository}#${number}`;
  if (collection === "pulls") {
    const pullRequest = fixture.github.pullRequests?.[qualifiedKey];
    if (!pullRequest) failWith("gh: Not Found (HTTP 404)");
    return {
      stdout: JSON.stringify({
        number: Number(number),
        title: pullRequest.title,
        body: pullRequest.body,
        html_url: `https://github.com/${repository}/pull/${number}`,
      }),
    };
  }
  const issue = ghIssueRecord(fixture, qualifiedKey);
  if (!issue) failWith("gh: Not Found (HTTP 404)");
  if (subresource === undefined) return { stdout: JSON.stringify(ghRestIssue(fixture, qualifiedKey)) };
  if (subresource === "comments") {
    const restComments = (issue.comments ?? []).map((comment) => ({
      id: comment.id,
      user: { login: comment.author },
      created_at: comment.createdAt,
      body: comment.body,
      html_url: ghCommentUrl(qualifiedKey, comment),
    }));
    return { stdout: JSON.stringify(pageOf(restComments, parameters, 30, paginateAll)) };
  }
  if (subresource === "parent") {
    if (!issue.parent) failWith("gh: Not Found (HTTP 404)");
    return { stdout: JSON.stringify(ghRestIssueOrStub(fixture, issue.parent)) };
  }
  const relationKeys = { sub_issues: issue.subIssues, "dependencies/blocked_by": issue.blockedBy, "dependencies/blocking": issue.blocking }[
    subresource
  ];
  if (relationKeys === undefined && !(subresource in { sub_issues: 1, "dependencies/blocked_by": 1, "dependencies/blocking": 1 })) {
    failWith("gh: Not Found (HTTP 404)");
  }
  return {
    stdout: JSON.stringify(
      pageOf(
        (relationKeys ?? []).map((key) => ghRestIssueOrStub(fixture, key)),
        parameters,
        30,
        paginateAll,
      ),
    ),
  };
}

// ---------------------------------------------------------------- glab

function gitlabIssueJson(fixture, iid) {
  const issue = fixture.gitlab.issues[iid];
  const projectPath = fixture.gitlab.projectPath;
  return {
    id: 1000 + Number(iid),
    iid: Number(iid),
    project_id: 77,
    title: issue.title,
    description: issue.description ?? "",
    state: "opened",
    web_url: `https://gitlab.com/${projectPath}/-/issues/${iid}`,
    references: { short: `#${iid}`, relative: `#${iid}`, full: `${projectPath}#${iid}` },
    user_notes_count: (issue.notes ?? []).filter((note) => !note.system).length,
    epic: issue.epic ?? null,
    epic_iid: issue.epic?.iid ?? null,
    author: { username: "reporter" },
  };
}

function gitlabIidOf(reference) {
  return String(/(\d+)\/?$/.exec(reference.replace(/^#/, ""))?.[1] ?? reference);
}

function fakeGlab(fixture, cliArguments) {
  const argumentList = [...cliArguments];
  const [command, subcommand] = argumentList;
  if (command === "issue" && subcommand === "view") {
    argumentList.splice(0, 2);
    takeOption(argumentList, "-R", "--repo");
    const outputFormat = takeOption(argumentList, "--output", "-F");
    takeFlag(argumentList, "-c", "--comments", "-s", "--system-logs");
    const reference = argumentList.find((argument) => !argument.startsWith("-"));
    const iid = gitlabIidOf(reference);
    applyInjectedFailure(injectedFailure(fixture, "glab", `issue:${iid}`));
    if (!fixture.gitlab.issues[iid]) failWith("404 Not Found");
    if (outputFormat !== "json") failWith("fake glab: issue view needs --output json");
    return { stdout: JSON.stringify(gitlabIssueJson(fixture, iid)) };
  }
  if (command === "api") return fakeGlabApi(fixture, argumentList.slice(1));
  failWith(`fake glab: unsupported command: ${cliArguments.join(" ")}`);
}

// GitLab returns at most `first` children per page while `count` keeps the true total; a fake that
// ignored the page size would hide a query that drops the overflow before it can be listed (R5a).
function graphqlResponseHonoringChildPage(graphqlResponse, fieldValues) {
  const queryText = fieldValues.find((fieldValue) => fieldValue.startsWith("query="))?.slice("query=".length) ?? "";
  const childPageSizeMatch = /children\s*\(\s*first\s*:\s*(\d+)/.exec(queryText);
  if (!childPageSizeMatch) return graphqlResponse;
  const pagedResponse = structuredClone(graphqlResponse);
  for (const workItem of pagedResponse?.data?.project?.workItems?.nodes ?? []) {
    for (const widget of workItem?.widgets ?? []) {
      if (widget?.type === "HIERARCHY" && Array.isArray(widget.children?.nodes)) {
        widget.children.nodes = widget.children.nodes.slice(0, Number(childPageSizeMatch[1]));
      }
    }
  }
  return pagedResponse;
}

function fakeGlabApi(fixture, apiArguments) {
  const argumentList = [...apiArguments];
  const paginateAll = takeFlag(argumentList, "--paginate");
  takeFlag(argumentList, "-i", "--include", "--silent");
  takeAllOptions(argumentList, "-H", "--header");
  const method = takeOption(argumentList, "-X", "--method") ?? "GET";
  const fieldValues = [...takeAllOptions(argumentList, "-f", "--raw-field"), ...takeAllOptions(argumentList, "-F", "--field")];
  const endpoint = argumentList.find((argument) => !argument.startsWith("-"));
  if (endpoint === "graphql") {
    applyInjectedFailure(injectedFailure(fixture, "glab", "graphql"));
    return { stdout: JSON.stringify(graphqlResponseHonoringChildPage(fixture.gitlab.graphql ?? { data: { project: null } }, fieldValues)) };
  }
  const { path, parameters: queryParameters } = splitPathAndQuery(endpoint);
  const parameters = { ...queryParameters, ...fieldParameters(fieldValues) };
  applyInjectedFailure(injectedFailure(fixture, "glab", `api:${path}`));
  if (method !== "GET") failWith(`fake glab: api ${method} is a write; tracker reads only`);
  const routeMatch = /^projects\/[^/]+\/(issues|merge_requests)\/(\d+)(?:\/(.+))?$/.exec(path);
  if (!routeMatch) failWith("glab: 404 Not Found");
  const [, collection, iid, subresource] = routeMatch;
  if (collection === "merge_requests") {
    const mergeRequest = fixture.gitlab.mergeRequests?.[iid];
    if (!mergeRequest) failWith("glab: 404 Not Found");
    return { stdout: JSON.stringify(gitlabMergeRequestJson(fixture, iid)) };
  }
  const issue = fixture.gitlab.issues[iid];
  if (!issue) failWith("glab: 404 Not Found");
  if (subresource === undefined) return { stdout: JSON.stringify(gitlabIssueJson(fixture, iid)) };
  if (subresource === "notes") {
    let notes = (issue.notes ?? []).map((note, noteIndex) => ({
      id: 5000 + noteIndex,
      body: note.body,
      author: { id: 1, username: note.author, name: note.author, state: "active" },
      created_at: note.createdAt,
      updated_at: note.createdAt,
      system: note.system === true,
      internal: false,
      noteable_iid: Number(iid),
      noteable_type: "Issue",
    }));
    if (parameters.activity_filter === "only_comments") notes = notes.filter((note) => !note.system);
    if (parameters.activity_filter === "only_activity") notes = notes.filter((note) => note.system);
    notes.sort((left, right) => left.created_at.localeCompare(right.created_at));
    if ((parameters.sort ?? "desc") === "desc") notes.reverse();
    return { stdout: JSON.stringify(pageOf(notes, parameters, 20, paginateAll)) };
  }
  if (subresource === "links") {
    return {
      stdout: JSON.stringify(
        (issue.links ?? []).map((link) => {
          const { description, ...linkedIssue } = gitlabIssueJson(fixture, link.iid);
          return {
            ...linkedIssue,
            issue_link_id: 900 + Number(link.iid),
            link_type: link.linkType,
            link_created_at: "2026-10-02T00:00:00Z",
          };
        }),
      ),
    };
  }
  if (subresource === "closed_by" || subresource === "related_merge_requests") {
    return { stdout: JSON.stringify((issue.closedBy ?? []).map((mergeRequestIid) => gitlabMergeRequestJson(fixture, mergeRequestIid))) };
  }
  failWith("glab: 404 Not Found");
}

function gitlabMergeRequestJson(fixture, iid) {
  const mergeRequest = fixture.gitlab.mergeRequests[iid];
  const projectPath = fixture.gitlab.projectPath;
  return {
    id: 3000 + Number(iid),
    iid: Number(iid),
    project_id: 77,
    title: mergeRequest.title,
    description: mergeRequest.description,
    state: "merged",
    web_url: `https://gitlab.com/${projectPath}/-/merge_requests/${iid}`,
    references: { short: `!${iid}`, relative: `!${iid}`, full: `${projectPath}!${iid}` },
  };
}

// ---------------------------------------------------------------- curl (Jira REST v2)

function parseCurlArguments(cliArguments) {
  const parsed = {
    failOnHttpError: false,
    headers: [],
    method: undefined,
    data: undefined,
    outputPath: undefined,
    writeOut: undefined,
    url: undefined,
  };
  const optionsWithValue = {
    "-u": "user",
    "--user": "user",
    "-X": "method",
    "--request": "method",
    "-H": "header",
    "--header": "header",
    "-d": "data",
    "--data": "data",
    "--data-raw": "data",
    "--data-binary": "data",
    "-o": "outputPath",
    "--output": "outputPath",
    "-w": "writeOut",
    "--write-out": "writeOut",
    "--max-time": "ignored",
    "-m": "ignored",
    "--connect-timeout": "ignored",
    "--retry": "ignored",
    "--data-urlencode": "dataUrlencode",
  };
  const dataUrlencodeValues = [];
  for (let argumentIndex = 0; argumentIndex < cliArguments.length; argumentIndex++) {
    const argument = cliArguments[argumentIndex];
    if (optionsWithValue[argument]) {
      const value = cliArguments[++argumentIndex];
      const target = optionsWithValue[argument];
      if (target === "header") parsed.headers.push(value);
      else if (target === "dataUrlencode") dataUrlencodeValues.push(value);
      else if (target !== "ignored" && target !== "user") parsed[target] = value;
    } else if (argument === "--fail" || argument === "--fail-with-body") {
      parsed.failOnHttpError = argument === "--fail";
    } else if (/^-[a-zA-Z]+$/.test(argument)) {
      if (argument.includes("f")) parsed.failOnHttpError = true;
      if (argument.includes("G")) parsed.getWithData = true;
    } else if (argument === "--get") {
      parsed.getWithData = true;
    } else if (/^https?:\/\//.test(argument)) {
      parsed.url = argument;
    }
  }
  if (dataUrlencodeValues.length > 0) {
    const encoded = dataUrlencodeValues.map((value) => {
      const separatorIndex = value.indexOf("=");
      return `${value.slice(0, separatorIndex)}=${encodeURIComponent(value.slice(separatorIndex + 1))}`;
    });
    parsed.url += (parsed.url.includes("?") ? "&" : "?") + encoded.join("&");
  }
  return parsed;
}

function jiraIssueJson(fixture, issueKey, requestedFields) {
  const issue = fixture.jira.issues[issueKey];
  const comments = (issue.comments ?? []).map((comment) => jiraCommentJson(fixture, issueKey, comment));
  const embeddedLimit = fixture.jira.embeddedCommentLimit ?? comments.length;
  const allFields = {
    summary: issue.summary,
    description: issue.description ?? null,
    issuetype: { name: issue.issueType ?? "Story" },
    status: { name: "To Do" },
    comment: { startAt: 0, maxResults: embeddedLimit, total: comments.length, comments: comments.slice(0, embeddedLimit) },
    issuelinks: (issue.links ?? []).map((link, linkIndex) => {
      const linkType = fixture.jira.linkTypes[link.type];
      const linkedIssue = {
        id: `1${linkIndex}`,
        key: link.key,
        fields: { summary: fixture.jira.issues[link.key]?.summary ?? link.key, status: { name: "To Do" } },
      };
      return {
        id: `70${linkIndex}`,
        type: { name: link.type, inward: linkType.inward, outward: linkType.outward },
        ...(link.direction === "outward" ? { outwardIssue: linkedIssue } : { inwardIssue: linkedIssue }),
      };
    }),
    parent: issue.parent
      ? {
          id: "100",
          key: issue.parent,
          fields: { summary: fixture.jira.issues[issue.parent]?.summary ?? issue.parent, status: { name: "To Do" } },
        }
      : undefined,
    subtasks: (issue.subtasks ?? []).map((subtaskKey) => ({
      id: "200",
      key: subtaskKey,
      fields: { summary: fixture.jira.issues[subtaskKey]?.summary ?? subtaskKey },
    })),
  };
  const fields = {};
  const wantsAll = !requestedFields || requestedFields.includes("*all") || requestedFields.includes("*navigable");
  for (const [fieldName, fieldValue] of Object.entries(allFields)) {
    if (fieldValue === undefined) continue;
    if (wantsAll || requestedFields.includes(fieldName)) fields[fieldName] = fieldValue;
  }
  return { id: `10${issueKey.split("-")[1]}`, key: issueKey, self: `${process.env.JIRA_BASE_URL}/rest/api/2/issue/${issueKey}`, fields };
}

function jiraCommentJson(fixture, issueKey, comment) {
  return {
    id: String(comment.id),
    self: `${process.env.JIRA_BASE_URL}/rest/api/2/issue/${issueKey}/comment/${comment.id}`,
    author: { accountId: `acct-${comment.author}`, displayName: comment.author },
    body: comment.body,
    created: comment.created,
    updated: comment.created,
  };
}

function jiraKeysOfJql(fixture, jqlText) {
  const matchingKeys = new Set();
  for (const parentMatch of jqlText.matchAll(/parent\s*(?:=|in)\s*\(?\s*"?([A-Z][A-Z0-9_]+-\d+)"?/gi)) {
    for (const [issueKey, issue] of Object.entries(fixture.jira.issues)) if (issue.parent === parentMatch[1]) matchingKeys.add(issueKey);
  }
  for (const keyListMatch of jqlText.matchAll(/(?:issue)?key\s+in\s*\(([^)]*)\)/gi)) {
    for (const issueKey of keyListMatch[1].split(",").map((key) => key.trim().replace(/"/g, ""))) {
      if (fixture.jira.issues[issueKey]) matchingKeys.add(issueKey);
    }
  }
  for (const keyMatch of jqlText.matchAll(/(?:issue)?key\s*=\s*"?([A-Z][A-Z0-9_]+-\d+)"?/gi)) {
    if (fixture.jira.issues[keyMatch[1]]) matchingKeys.add(keyMatch[1]);
  }
  return [...matchingKeys];
}

function jiraResponse(fixture, method, url, requestData) {
  const parsedUrl = new URL(url);
  const apiPath = parsedUrl.pathname.replace(/^\/+/, "/");
  const searchParameters = Object.fromEntries(parsedUrl.searchParams);
  const notFound = { status: 404, body: { errorMessages: ["Issue does not exist or you do not have permission to see it."], errors: {} } };
  if (/^\/rest\/api\/2\/search(\/jql)?$/.test(apiPath)) {
    const requestBody = requestData ? JSON.parse(requestData) : {};
    const jqlText = requestBody.jql ?? searchParameters.jql ?? "";
    const requestedFields = Array.isArray(requestBody.fields) ? requestBody.fields : searchParameters.fields?.split(",");
    const issues = jiraKeysOfJql(fixture, jqlText).map((issueKey) => jiraIssueJson(fixture, issueKey, requestedFields));
    return { status: 200, body: { startAt: 0, maxResults: 50, total: issues.length, isLast: true, issues } };
  }
  const issueRouteMatch = /^\/rest\/api\/2\/issue\/([A-Z][A-Z0-9_]+-\d+)(?:\/(comment|remotelink))?$/.exec(apiPath);
  if (!issueRouteMatch || method !== "GET") return { status: 405, body: { errorMessages: ["fake curl: unsupported route or write"] } };
  const [, issueKey, subresource] = issueRouteMatch;
  const issue = fixture.jira.issues[issueKey];
  if (!issue) return notFound;
  if (subresource === undefined) return { status: 200, body: jiraIssueJson(fixture, issueKey, searchParameters.fields?.split(",")) };
  if (subresource === "remotelink") {
    if (issue.remoteLinksStatus) return { status: issue.remoteLinksStatus, body: { errorMessages: ["not found"] } };
    return {
      status: 200,
      body: (issue.remoteLinks ?? []).map((remoteLink, linkIndex) => ({
        id: 10000 + linkIndex,
        self: `${process.env.JIRA_BASE_URL}/rest/api/2/issue/${issueKey}/remotelink/${10000 + linkIndex}`,
        object: { url: remoteLink.url, title: remoteLink.title },
      })),
    };
  }
  const comments = (issue.comments ?? []).map((comment) => jiraCommentJson(fixture, issueKey, comment));
  comments.sort((left, right) => left.created.localeCompare(right.created));
  if (searchParameters.orderBy === "-created") comments.reverse();
  const pageLimit = fixture.jira.commentPageLimit ?? 5000;
  const startAt = Number(searchParameters.startAt ?? 0);
  const maxResults = Math.min(Number(searchParameters.maxResults ?? pageLimit), pageLimit);
  return { status: 200, body: { startAt, maxResults, total: comments.length, comments: comments.slice(startAt, startAt + maxResults) } };
}

function fakeCurl(fixture, cliArguments) {
  const parsed = parseCurlArguments(cliArguments);
  if (!parsed.url) failWith("curl: no URL specified", 2);
  const jiraBaseUrl = (process.env.JIRA_BASE_URL ?? "").replace(/\/$/, "");
  if (!jiraBaseUrl || !parsed.url.startsWith(jiraBaseUrl)) {
    failWith(`curl: (6) fake curl refuses a request outside the Jira base URL: ${parsed.url}`, 6);
  }
  const method = (parsed.method ?? (parsed.data && !parsed.getWithData ? "POST" : "GET")).toUpperCase();
  const effectiveMethod = method === "POST" && /\/rest\/api\/2\/search(\/jql)?$/.test(new URL(parsed.url).pathname) ? "GET" : method;
  const callTarget = `${method} ${new URL(parsed.url).pathname}`;
  const failure = injectedFailure(fixture, "curl", callTarget);
  if (failure?.kind === "interrupt") throw new FakeExit({ interrupt: true });
  if (failure?.kind === "error") failWith("curl: (7) Failed to connect to jira.example.com port 443: Connection refused", 7);
  const response =
    failure?.kind === "status"
      ? { status: failure.status, body: { errorMessages: [`fake status ${failure.status}`] } }
      : jiraResponse(fixture, effectiveMethod, parsed.url, parsed.data);
  if (parsed.failOnHttpError && response.status >= 400) {
    failWith(`curl: (22) The requested URL returned error: ${response.status}`, 22);
  }
  const bodyText = JSON.stringify(response.body);
  let stdout = "";
  if (parsed.outputPath && parsed.outputPath !== "-") writeFileSync(parsed.outputPath, bodyText);
  else stdout += bodyText;
  if (parsed.writeOut !== undefined) {
    stdout += parsed.writeOut
      .replace(/%\{(?:http_code|response_code)\}/g, String(response.status))
      .replace(/\\n/g, "\n")
      .replace(/\\t/g, "\t");
  }
  return { stdout };
}
