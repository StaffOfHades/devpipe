import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export type ForgeName = "github" | "gitlab" | "bitbucket";

const forgeNames: ForgeName[] = ["github", "gitlab", "bitbucket"];

export interface ForgeIssue {
  forgeName: ForgeName;
  issueReference: string;
  url: string;
  title: string;
  body: string;
}

function originRemoteUrl(repositoryDirectory: string): string | undefined {
  try {
    return execFileSync("git", ["remote", "get-url", "origin"], {
      cwd: repositoryDirectory,
      stdio: "pipe",
    })
      .toString()
      .trim();
  } catch {
    return undefined;
  }
}

export function detectForge(repositoryDirectory: string): ForgeName | undefined {
  const configPath = join(repositoryDirectory, ".devpipe.json");
  if (existsSync(configPath)) {
    try {
      const configuredForge = JSON.parse(readFileSync(configPath, "utf8")).forge;
      if (forgeNames.includes(configuredForge)) return configuredForge;
    } catch {}
  }
  const remoteUrl = originRemoteUrl(repositoryDirectory);
  if (!remoteUrl) return undefined;
  // Extract the bare host from any remote URL shape — https://host/…,
  // ssh://git@host/…, or scp-style git@host:… — by stripping the scheme,
  // then the user@ prefix, then cutting at the first / or : separator.
  const remoteHost = remoteUrl.replace(/^[a-z+]+:\/\//, "").replace(/^[^@]+@/, "").split(/[/:]/)[0];
  return forgeNames.find((forgeName) => remoteHost.includes(forgeName));
}

export function bitbucketRepositoryPath(repositoryDirectory: string): string {
  const remoteUrl = originRemoteUrl(repositoryDirectory) ?? "";
  const repositoryPath = /bitbucket[^/:]*[/:]([^/]+\/[^/.]+)/.exec(remoteUrl)?.[1];
  if (!repositoryPath) throw new Error(`cannot parse Bitbucket repository from remote: ${remoteUrl}`);
  return repositoryPath;
}

export function bitbucketAuthenticationArguments(): string[] {
  return process.env.BITBUCKET_USERNAME && process.env.BITBUCKET_APP_PASSWORD
    ? ["-u", `${process.env.BITBUCKET_USERNAME}:${process.env.BITBUCKET_APP_PASSWORD}`]
    : [];
}

export function fetchForgeIssue(repositoryDirectory: string, issueReference: string): ForgeIssue {
  const forgeName = detectForge(repositoryDirectory);
  if (!forgeName) {
    throw new Error(
      'cannot detect forge: origin remote host matches no known forge and .devpipe.json has no "forge" key',
    );
  }
  return fetchIssueFromForge(forgeName, repositoryDirectory, issueReference);
}

export function fetchIssueFromForge(
  forgeName: ForgeName,
  repositoryDirectory: string,
  issueReference: string,
): ForgeIssue {
  if (forgeName === "github") {
    const issueJson = JSON.parse(
      execFileSync("gh", ["issue", "view", issueReference, "--json", "number,title,body,url"], {
        cwd: repositoryDirectory,
        stdio: "pipe",
      }).toString(),
    );
    return {
      forgeName,
      issueReference: `#${issueJson.number}`,
      url: issueJson.url,
      title: issueJson.title,
      body: issueJson.body ?? "",
    };
  }

  if (forgeName === "gitlab") {
    const issueJson = JSON.parse(
      execFileSync("glab", ["issue", "view", issueReference, "--output", "json"], {
        cwd: repositoryDirectory,
        stdio: "pipe",
      }).toString(),
    );
    return {
      forgeName,
      issueReference: `#${issueJson.iid}`,
      url: issueJson.web_url,
      title: issueJson.title,
      body: issueJson.description ?? "",
    };
  }

  const repositoryPath = bitbucketRepositoryPath(repositoryDirectory);
  const authenticationArguments = bitbucketAuthenticationArguments();
  const issueJson = JSON.parse(
    execFileSync(
      "curl",
      [
        "-sf",
        ...authenticationArguments,
        `https://api.bitbucket.org/2.0/repositories/${repositoryPath}/issues/${issueReference}`,
      ],
      { stdio: "pipe" },
    ).toString(),
  );
  return {
    forgeName,
    issueReference: `#${issueJson.id}`,
    url: issueJson.links?.html?.href ?? "",
    title: issueJson.title,
    body: issueJson.content?.raw ?? "",
  };
}

export function forgeIssueMarkdown(forgeIssue: ForgeIssue): string {
  return (
    `# Issue ${forgeIssue.issueReference} — ${forgeIssue.title}\n\n` +
    `Forge: ${forgeIssue.forgeName}\nURL: ${forgeIssue.url}\n\n${forgeIssue.body}\n`
  );
}
