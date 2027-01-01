import type { Forge, ForgeIssue, ForgeMergeRequest, ForgeMergeRequestStatus, FormalReviewAction, MergeRequestDocument } from "./forge.js";
import { originRemoteUrl, runForgeCommand } from "./forgeCommand.js";

// Bitbucket Cloud REST 2.0 objects, as far as they are read.
interface BitbucketLinksJson {
  html?: { href?: string };
}

interface BitbucketIssueJson {
  id: number;
  title: string;
  links?: BitbucketLinksJson;
  content?: { raw?: string | null };
}

interface BitbucketPullRequestEndJson {
  branch: { name: string };
  commit: { hash: string };
}

interface BitbucketPullRequestJson {
  id: number;
  title: string;
  description?: string | null;
  links?: BitbucketLinksJson;
  author?: { display_name?: string };
  destination: BitbucketPullRequestEndJson;
  source: BitbucketPullRequestEndJson;
  state?: string;
  updated_on?: string | null;
}

// Bitbucket Cloud REST 2.0 through curl: there is no first-party CLI to lean on.
export class BitbucketForge implements Forge {
  readonly forgeName = "bitbucket";

  constructor(private readonly repositoryDirectory: string) {}

  private repositoryApiUrl(resourcePath: string): string {
    const remoteUrl = originRemoteUrl(this.repositoryDirectory) ?? "";
    const repositoryPath = /bitbucket[^/:]*[/:]([^/]+\/[^/.]+)/.exec(remoteUrl)?.[1];
    if (!repositoryPath) throw new Error(`cannot parse Bitbucket repository from remote: ${remoteUrl}`);
    return `https://api.bitbucket.org/2.0/repositories/${repositoryPath}/${resourcePath}`;
  }

  // postedJson: undefined reads, null posts with no body, anything else posts that JSON.
  private request(resourcePath: string, postedJson?: unknown): string {
    const authenticationArguments =
      process.env.BITBUCKET_USERNAME && process.env.BITBUCKET_APP_PASSWORD
        ? ["-u", `${process.env.BITBUCKET_USERNAME}:${process.env.BITBUCKET_APP_PASSWORD}`]
        : [];
    const resourceUrl = this.repositoryApiUrl(resourcePath);
    if (postedJson === undefined) return runForgeCommand("curl", ["-sf", ...authenticationArguments, resourceUrl]);
    if (postedJson === null) return runForgeCommand("curl", ["-sf", ...authenticationArguments, "-X", "POST", resourceUrl]);
    // The body goes through stdin: a review can outgrow what an argument may carry.
    return runForgeCommand(
      "curl",
      ["-sf", ...authenticationArguments, "-X", "POST", "-H", "Content-Type: application/json", "--data-binary", "@-", resourceUrl],
      { standardInput: JSON.stringify(postedJson) },
    );
  }

  private issueFromJson(issueJson: BitbucketIssueJson): ForgeIssue {
    return {
      forgeName: this.forgeName,
      issueReference: `#${issueJson.id}`,
      url: issueJson.links?.html?.href ?? "",
      title: issueJson.title,
      body: issueJson.content?.raw ?? "",
    };
  }

  fetchIssue(issueReference: string): ForgeIssue {
    return this.issueFromJson(JSON.parse(this.request(`issues/${issueReference}`)));
  }

  createIssue(title: string, body: string): ForgeIssue {
    const createdIssue = this.issueFromJson(JSON.parse(this.request("issues", { title, content: { raw: body } })));
    return { ...createdIssue, title, body };
  }

  commentOnIssue(issueReference: string, commentBody: string): void {
    this.request(`issues/${issueReference.replace(/^#/, "")}/comments`, { content: { raw: commentBody } });
  }

  fetchMergeRequest(mergeRequestNumber: string): ForgeMergeRequest {
    const pullRequestJson: BitbucketPullRequestJson = JSON.parse(this.request(`pullrequests/${mergeRequestNumber}`));
    return {
      forgeName: this.forgeName,
      mergeRequestNumber: String(pullRequestJson.id),
      url: pullRequestJson.links?.html?.href ?? "",
      title: pullRequestJson.title,
      body: pullRequestJson.description ?? "",
      authorLogin: pullRequestJson.author?.display_name ?? "unknown",
      baseRefName: pullRequestJson.destination?.branch?.name,
      headRefName: pullRequestJson.source?.branch?.name,
      headSha: pullRequestJson.source?.commit?.hash,
    };
  }

  // Bitbucket has no merged-at field; a merged pull request is not updated again in practice.
  fetchMergeRequestStatus(mergeRequestNumber: string): ForgeMergeRequestStatus {
    const pullRequestJson: BitbucketPullRequestJson = JSON.parse(this.request(`pullrequests/${mergeRequestNumber}`));
    return {
      state: pullRequestJson.state === "MERGED" ? "merged" : pullRequestJson.state === "OPEN" ? "open" : "closed",
      mergedAt: pullRequestJson.updated_on ?? undefined,
    };
  }

  // No lookup by branch is implemented: publish always posts a new pull request.
  findMergeRequestUrl(_branchName: string): string | undefined {
    return undefined;
  }

  openOrUpdateMergeRequest(branchName: string, document: MergeRequestDocument): string {
    const pullRequestJson: Partial<BitbucketPullRequestJson> = JSON.parse(
      this.request("pullrequests", { title: document.title, description: document.body, source: { branch: { name: branchName } } }),
    );
    return pullRequestJson.links?.html?.href ?? "";
  }

  // No hidden head ref exists here, so only a same-repository pull request's branch resolves.
  mergeRequestHeadFetchRef(mergeRequest: ForgeMergeRequest): string {
    return mergeRequest.headRefName;
  }

  postMergeRequestReview(mergeRequestNumber: string, reviewBody: string, formalReviewAction?: FormalReviewAction): boolean {
    this.request(`pullrequests/${mergeRequestNumber}/comments`, { content: { raw: reviewBody } });
    if (formalReviewAction !== undefined) this.request(`pullrequests/${mergeRequestNumber}/${formalReviewAction}`, null);
    return true;
  }
}
