import type { Forge, ForgeIssue, ForgeMergeRequest, ForgeMergeRequestStatus, FormalReviewAction, MergeRequestDocument } from "../forge.js";
import { rethrowRunInterruption } from "../runInterruption.js";
import { runForgeCommand, type CommandRunner } from "./forgeCommand.js";

export class GithubForge implements Forge {
  readonly forgeName = "github";

  constructor(
    private readonly repositoryDirectory: string,
    private readonly runCommand: CommandRunner = runForgeCommand,
  ) {}

  private gh(ghArguments: string[], standardInput?: string): string {
    return this.runCommand("gh", ghArguments, { workingDirectory: this.repositoryDirectory, standardInput });
  }

  fetchIssue(issueReference: string): ForgeIssue {
    const issueJson = JSON.parse(this.gh(["issue", "view", issueReference, "--json", "number,title,body,url"]));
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
    const pullRequestJson = JSON.parse(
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
    const pullRequestJson = JSON.parse(this.gh(["pr", "view", mergeRequestNumber, "--json", "state,mergedAt"]));
    return {
      state: pullRequestJson.state === "MERGED" ? "merged" : pullRequestJson.state === "OPEN" ? "open" : "closed",
      mergedAt: pullRequestJson.mergedAt ?? undefined,
    };
  }

  findMergeRequestUrl(branchName: string): string | undefined {
    try {
      return JSON.parse(this.gh(["pr", "view", branchName, "--json", "url"])).url;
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
