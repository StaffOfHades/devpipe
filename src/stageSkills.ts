import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { excludeFromProject } from "./specRepository.js";

// Stages load skills from the run directory's .claude/skills only (settingSources is
// project-only), so the skills devpipe's own prompts depend on travel with devpipe.
const stageSkillNames = ["spec-authoring", "code-search", "observations"];
const managedMarkerFileName = ".devpipe-managed";

const bundledSkillsRoot = fileURLToPath(new URL("../.claude/skills/", import.meta.url));

export interface StageSkillInstallation {
  installedSkillNames: string[];
  repositoryOwnedSkillNames: string[];
}

function isTrackedByGit(workingDirectory: string, relativePath: string): boolean {
  return (
    execFileSync("git", ["ls-files", "--", relativePath], { cwd: workingDirectory, stdio: "pipe" })
      .toString()
      .trim() !== ""
  );
}

// The target repo always wins a name collision: a skill directory that is tracked, or
// that exists untracked without our marker (the developer's own work in a --no-worktree
// checkout), is left alone. Only directories carrying the marker are devpipe's, so a
// resumed run refreshes them to the current bundled version.
export function installStageSkills(
  workingDirectory: string,
  skillsSourceRoot: string = bundledSkillsRoot,
): StageSkillInstallation {
  const installation: StageSkillInstallation = { installedSkillNames: [], repositoryOwnedSkillNames: [] };
  for (const skillName of stageSkillNames) {
    const relativePath = join(".claude", "skills", skillName);
    const destinationPath = join(workingDirectory, relativePath);
    const ownedByRepository =
      isTrackedByGit(workingDirectory, relativePath) ||
      (existsSync(destinationPath) && !existsSync(join(destinationPath, managedMarkerFileName)));
    if (ownedByRepository) {
      installation.repositoryOwnedSkillNames.push(skillName);
      continue;
    }
    rmSync(destinationPath, { recursive: true, force: true });
    mkdirSync(join(workingDirectory, ".claude", "skills"), { recursive: true });
    cpSync(join(skillsSourceRoot, skillName), destinationPath, { recursive: true });
    writeFileSync(join(destinationPath, managedMarkerFileName), "installed by devpipe; replaced on every run\n");
    excludeFromProject(workingDirectory, `/${relativePath.split("\\").join("/")}/`);
    installation.installedSkillNames.push(skillName);
  }
  return installation;
}

export function installStageSkillsAnnounced(workingDirectory: string): void {
  const { repositoryOwnedSkillNames } = installStageSkills(workingDirectory);
  if (repositoryOwnedSkillNames.length > 0) {
    console.log(`skills: using this repo's own ${repositoryOwnedSkillNames.join(", ")} (devpipe's copy not installed)`);
  }
}
