import { rethrowRunInterruption } from "../platform/runInterruption.js";
import type { Forge, ForgeIssue, ForgeMergeRequest, ForgeMergeRequestStatus, FormalReviewAction, MergeRequestDocument } from "./forge.js";
import { runForgeCommand } from "./forgeCommand.js";

// What `gh … --json <fields>` answers, as far as it is read: the requested fields are gh's
// contract, anything nullable on GitHub's side is optional.
export const githubIssueViewFields = "number,title,body,url";

export interface GithubIssueViewJson {
  number: number;
  url: string;
  title: string;
  body?: string | null;
}

interface GithubPullRequestViewJson extends GithubIssueViewJson {
  author?: { login?: string } | null;
  baseRefName: string;
  headRefName: string;
  headRefOid: string;
}

interface GithubPullRequestStateJson {
  state?: string;
  mergedAt?: string | null;
}

export class GithubForge implements Forge {
  readonly forgeName = "github";

  constructor(private readonly repositoryDirectory: string) {}

  private gh(ghArguments: string[], standardInput?: string): string {
    return runForgeCommand("gh", ghArguments, { workingDirectory: this.repositoryDirectory, standardInput });
  }

  fetchIssue(issueReference: string): ForgeIssue {
    const issueJson: GithubIssueViewJson = JSON.parse(this.gh(["issue", "view", issueReference, "--json", githubIssueViewFields]));
    return {
      forgeName: this.forgeName,
      issueReference: `#${issueJson.number}`,
      url: issueJson.url,
      title: issueJson.title,
      body: issueJson.body ?? "",
    };
  }

  createIssue(title: string, body: string): ForgeIssue {
    const createdUrl = this.gh(["issue", "create", "--title", title, "--body", body]);
    const issueNumber = /\/issues\/(\d+)/.exec(createdUrl)?.[1] ?? "";
    return { forgeName: this.forgeName, issueReference: `#${issueNumber}`, url: createdUrl, title, body };
  }

  commentOnIssue(issueReference: string, commentBody: string): void {
    this.gh(["issue", "comment", issueReference.replace(/^#/, ""), "--body", commentBody]);
  }

  fetchMergeRequest(mergeRequestNumber: string): ForgeMergeRequest {
    const pullRequestJson: GithubPullRequestViewJson = JSON.parse(
      this.gh(["pr", "view", mergeRequestNumber, "--json", "number,url,title,body,author,baseRefName,headRefName,headRefOid"]),
    );
    return {
      forgeName: this.forgeName,
      mergeRequestNumber: String(pullRequestJson.number),
      url: pullRequestJson.url,
      title: pullRequestJson.title,
      body: pullRequestJson.body ?? "",
      authorLogin: pullRequestJson.author?.login ?? "unknown",
      baseRefName: pullRequestJson.baseRefName,
      headRefName: pullRequestJson.headRefName,
      headSha: pullRequestJson.headRefOid,
    };
  }

  fetchMergeRequestStatus(mergeRequestNumber: string): ForgeMergeRequestStatus {
    const pullRequestJson: GithubPullRequestStateJson = JSON.parse(this.gh(["pr", "view", mergeRequestNumber, "--json", "state,mergedAt"]));
    return {
      state: pullRequestJson.state === "MERGED" ? "merged" : pullRequestJson.state === "OPEN" ? "open" : "closed",
      mergedAt: pullRequestJson.mergedAt ?? undefined,
    };
  }

  findMergeRequestUrl(branchName: string): string | undefined {
    try {
      const pullRequestJson: { url?: string } = JSON.parse(this.gh(["pr", "view", branchName, "--json", "url"]));
      return pullRequestJson.url;
    } catch (lookupError) {
      rethrowRunInterruption(lookupError, "merge request lookup");
      return undefined;
    }
  }

  openOrUpdateMergeRequest(branchName: string, document: MergeRequestDocument): string {
    const existingUrl = this.findMergeRequestUrl(branchName);
    if (existingUrl) {
      this.gh(["pr", "edit", branchName, "--title", document.title, "--body-file", "-"], document.body);
      return existingUrl;
    }
    return this.gh(["pr", "create", "--head", branchName, "--title", document.title, "--body-file", "-"], document.body);
  }

  // Every pull request head is a hidden ref on origin, so a cross-fork one is fetchable without
  // adding the fork as a remote.
  mergeRequestHeadFetchRef(mergeRequest: ForgeMergeRequest): string {
    return `pull/${mergeRequest.mergeRequestNumber}/head`;
  }

  postMergeRequestReview(mergeRequestNumber: string, reviewBody: string, formalReviewAction?: FormalReviewAction): boolean {
    if (formalReviewAction === undefined) this.gh(["pr", "comment", mergeRequestNumber, "--body-file", "-"], reviewBody);
    else this.gh(["pr", "review", mergeRequestNumber, `--${formalReviewAction}`, "--body-file", "-"], reviewBody);
    return true;
  }
}
