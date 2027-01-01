import { rethrowRunInterruption } from "../platform/runInterruption.js";
import type { Forge, ForgeIssue, ForgeMergeRequest, ForgeMergeRequestStatus, FormalReviewAction, MergeRequestDocument } from "./forge.js";
import { runForgeCommand } from "./forgeCommand.js";

// glab prints progress lines around the URL of what it created.
function urlLineOf(commandOutput: string): string | undefined {
  return commandOutput.split("\n").find((line) => line.startsWith("http"));
}

// What `glab … --output json` answers (GitLab's REST objects), as far as it is read.
export interface GitlabIssueViewJson {
  iid: number;
  web_url: string;
  title: string;
  description?: string | null;
  references?: { full?: string };
  user_notes_count?: number;
  epic?: { iid?: number; title?: string; web_url?: string; url?: string } | null;
}

interface GitlabMergeRequestViewJson {
  iid: number;
  web_url: string;
  title: string;
  description?: string | null;
  author?: { username?: string };
  target_branch: string;
  source_branch: string;
  sha: string;
  state?: string;
  merged_at?: string | null;
}

export class GitlabForge implements Forge {
  readonly forgeName = "gitlab";

  constructor(private readonly repositoryDirectory: string) {}

  private glab(glabArguments: string[]): string {
    return runForgeCommand("glab", glabArguments, { workingDirectory: this.repositoryDirectory });
  }

  fetchIssue(issueReference: string): ForgeIssue {
    const issueJson: GitlabIssueViewJson = JSON.parse(this.glab(["issue", "view", issueReference, "--output", "json"]));
    return {
      forgeName: this.forgeName,
      issueReference: `#${issueJson.iid}`,
      url: issueJson.web_url,
      title: issueJson.title,
      body: issueJson.description ?? "",
    };
  }

  createIssue(title: string, body: string): ForgeIssue {
    const createdUrl = urlLineOf(this.glab(["issue", "create", "--title", title, "--description", body, "--yes"])) ?? "";
    const issueNumber = /\/issues\/(\d+)/.exec(createdUrl)?.[1] ?? "";
    return { forgeName: this.forgeName, issueReference: `#${issueNumber}`, url: createdUrl, title, body };
  }

  commentOnIssue(issueReference: string, commentBody: string): void {
    this.glab(["issue", "note", issueReference.replace(/^#/, ""), "--message", commentBody]);
  }

  fetchMergeRequest(mergeRequestNumber: string): ForgeMergeRequest {
    const mergeRequestJson: GitlabMergeRequestViewJson = JSON.parse(this.glab(["mr", "view", mergeRequestNumber, "--output", "json"]));
    return {
      forgeName: this.forgeName,
      mergeRequestNumber: String(mergeRequestJson.iid),
      url: mergeRequestJson.web_url,
      title: mergeRequestJson.title,
      body: mergeRequestJson.description ?? "",
      authorLogin: mergeRequestJson.author?.username ?? "unknown",
      baseRefName: mergeRequestJson.target_branch,
      headRefName: mergeRequestJson.source_branch,
      headSha: mergeRequestJson.sha,
    };
  }

  fetchMergeRequestStatus(mergeRequestNumber: string): ForgeMergeRequestStatus {
    const mergeRequestJson: GitlabMergeRequestViewJson = JSON.parse(this.glab(["mr", "view", mergeRequestNumber, "--output", "json"]));
    return {
      state: mergeRequestJson.state === "merged" ? "merged" : mergeRequestJson.state === "opened" ? "open" : "closed",
      mergedAt: mergeRequestJson.merged_at ?? undefined,
    };
  }

  findMergeRequestUrl(branchName: string): string | undefined {
    try {
      const mergeRequestJson: Partial<GitlabMergeRequestViewJson> = JSON.parse(this.glab(["mr", "view", branchName, "--output", "json"]));
      return mergeRequestJson.web_url;
    } catch (lookupError) {
      rethrowRunInterruption(lookupError, "merge request lookup");
      return undefined;
    }
  }

  openOrUpdateMergeRequest(branchName: string, document: MergeRequestDocument): string {
    const existingUrl = this.findMergeRequestUrl(branchName);
    if (existingUrl) {
      this.glab(["mr", "update", branchName, "--title", document.title, "--description", document.body]);
      return existingUrl;
    }
    const createOutput = this.glab([
      "mr",
      "create",
      "--source-branch",
      branchName,
      "--title",
      document.title,
      "--description",
      document.body,
      "--yes",
    ]);
    return urlLineOf(createOutput) ?? createOutput;
  }

  // Every merge request head is a hidden ref on origin, so a cross-fork one is fetchable without
  // adding the fork as a remote.
  mergeRequestHeadFetchRef(mergeRequest: ForgeMergeRequest): string {
    return `refs/merge-requests/${mergeRequest.mergeRequestNumber}/head`;
  }

  // glab has no request-changes action: that verdict stays in the note.
  postMergeRequestReview(mergeRequestNumber: string, reviewBody: string, formalReviewAction?: FormalReviewAction): boolean {
    this.glab(["mr", "note", mergeRequestNumber, "--message", reviewBody]);
    if (formalReviewAction === "request-changes") return false;
    if (formalReviewAction === "approve") this.glab(["mr", "approve", mergeRequestNumber]);
    return true;
  }
}
