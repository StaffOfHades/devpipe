import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { commitRepositoryPaths, specsDirectoryName, summaryFileRelativePath } from "./specRepository.js";

// The committed summaries form an Open Knowledge Format bundle rooted at specs/
// (GoogleCloudPlatform/knowledge-catalog, okf/SPEC.md): one markdown concept per
// shipped change, `type` the only required key, path as identity, index.md reserved.
export const okfVersion = "0.2";
export const summaryConceptType = "feature-summary";
const specsIndexFileName = "index.md";
export const summaryFileNamePattern = /^\d{4}-.*\.md$/;
const topLevelKeyPattern = /^([A-Za-z_][\w-]*):/;

export interface SummaryStamp {
  generatedAt: string;
  issueReference?: string;
}

export interface SpecsIndexEntry {
  fileName: string;
  title: string;
  description?: string;
}

// A frontmatter subset is enough here: top-level keys are recognised by name, existing
// lines are kept verbatim, and missing keys are appended. No YAML parser needed to add
// what the model left out, and nothing the model wrote is reinterpreted.
export function splitFrontmatter(documentText: string): { frontmatterLines: string[] | undefined; body: string } {
  if (!documentText.startsWith("---\n")) return { frontmatterLines: undefined, body: documentText };
  const closingFenceIndex = documentText.indexOf("\n---\n", 4);
  if (closingFenceIndex === -1) return { frontmatterLines: undefined, body: documentText };
  return {
    frontmatterLines: documentText.slice(4, closingFenceIndex).split("\n"),
    body: documentText.slice(closingFenceIndex + 5),
  };
}

function frontmatterKeys(frontmatterLines: string[]): Set<string> {
  return new Set(
    frontmatterLines.map((line) => topLevelKeyPattern.exec(line)?.[1]).filter((key): key is string => key !== undefined),
  );
}

function firstHeading(body: string): string | undefined {
  return body
    .split("\n")
    .find((line) => line.startsWith("# "))
    ?.slice(2)
    .trim();
}

function yamlString(value: string): string {
  return JSON.stringify(value);
}

export function stampSummaryFrontmatter(summaryText: string, stamp: SummaryStamp): string {
  const { frontmatterLines, body } = splitFrontmatter(summaryText);
  const lines = frontmatterLines ? [...frontmatterLines] : [];
  const presentKeys = frontmatterKeys(lines);
  if (!presentKeys.has("type")) lines.unshift(`type: ${summaryConceptType}`);
  if (!presentKeys.has("title")) {
    const heading = firstHeading(body);
    if (heading) lines.push(`title: ${yamlString(heading)}`);
  }
  if (!presentKeys.has("generated")) {
    lines.push("generated:", "  by: devpipe/merge-request", `  at: ${yamlString(stamp.generatedAt)}`);
  }
  if (stamp.issueReference && !presentKeys.has("sources")) {
    lines.push("sources:", `  - ${yamlString(stamp.issueReference)}`);
  }
  return `---\n${lines.join("\n")}\n---\n${body}`;
}

function unquote(value: string): string {
  const trimmed = value.trim();
  try {
    return trimmed.startsWith('"') ? String(JSON.parse(trimmed)) : trimmed.replace(/^'|'$/g, "");
  } catch {
    return trimmed;
  }
}

export function summaryIndexEntry(fileName: string, summaryText: string): SpecsIndexEntry {
  const { frontmatterLines, body } = splitFrontmatter(summaryText);
  const scalar = (key: string) =>
    frontmatterLines
      ?.map((line) => new RegExp(`^${key}:\\s*(.+)$`).exec(line)?.[1])
      .find((value): value is string => value !== undefined);
  const title = scalar("title");
  const description = scalar("description");
  return {
    fileName,
    title: title ? unquote(title) : (firstHeading(body) ?? fileName.replace(/\.md$/, "")),
    description: description ? unquote(description) : undefined,
  };
}

export function renderSpecsIndex(entries: SpecsIndexEntry[]): string {
  const sortedEntries = [...entries].sort((entryA, entryB) => entryA.fileName.localeCompare(entryB.fileName));
  const listing = sortedEntries
    .map((entry) => `- [${entry.title}](./${entry.fileName})${entry.description ? ` — ${entry.description}` : ""}`)
    .join("\n");
  return (
    `---\nokf_version: ${yamlString(okfVersion)}\n---\n# Specs\n\n` +
    `One summary per shipped change, written by devpipe's merge-request stage or by hand for a ` +
    `change made outside a run; the working spec folders never leave their run worktree.\n\n${listing}\n`
  );
}

export interface KnowledgeBundleOutcome {
  summaryStamped: boolean;
  indexRefreshed: boolean;
  committed: boolean;
}

// Runs after the merge-request stage and before the push, so the provenance fields the
// model must not invent (timestamps, issue refs) land in the same push as the summary.
export function finalizeKnowledgeBundle(
  repositoryDirectory: string,
  specDirectoryName: string,
  issueReference: string | undefined,
  generatedAt: string = new Date().toISOString(),
): KnowledgeBundleOutcome {
  const summaryRelativePath = summaryFileRelativePath(specDirectoryName);
  const summaryPath = join(repositoryDirectory, summaryRelativePath);
  if (!existsSync(summaryPath)) return { summaryStamped: false, indexRefreshed: false, committed: false };

  const summaryText = readFileSync(summaryPath, "utf8");
  const stampedText = stampSummaryFrontmatter(summaryText, { generatedAt, issueReference });
  const summaryStamped = stampedText !== summaryText;
  if (summaryStamped) writeFileSync(summaryPath, stampedText);

  const specsRoot = join(repositoryDirectory, specsDirectoryName);
  const entries = readdirSync(specsRoot)
    .filter((entry) => summaryFileNamePattern.test(entry))
    .map((entry) => summaryIndexEntry(entry, readFileSync(join(specsRoot, entry), "utf8")));
  const indexPath = join(specsRoot, specsIndexFileName);
  const indexText = renderSpecsIndex(entries);
  const indexRefreshed = !existsSync(indexPath) || readFileSync(indexPath, "utf8") !== indexText;
  if (indexRefreshed) writeFileSync(indexPath, indexText);

  const committed = commitRepositoryPaths(
    repositoryDirectory,
    [summaryRelativePath, join(specsDirectoryName, specsIndexFileName)],
    "devpipe: stamp summary frontmatter, refresh specs index",
  );
  return { summaryStamped, indexRefreshed, committed };
}
