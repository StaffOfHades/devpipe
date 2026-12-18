import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bashDenialReason, createGuardrailHook, fileWriteDenialReason, guardrailDenialReason } from "../../dist/stage/guardrails.js";

function runLayout(writeScope = "spec-folder") {
  const workingDirectory = mkdtempSync(join(tmpdir(), "devpipe-guardrails-"));
  const specDirectory = join(workingDirectory, "specs", "0001-x");
  mkdirSync(join(workingDirectory, ".claude"), { recursive: true });
  mkdirSync(join(workingDirectory, ".git"), { recursive: true });
  mkdirSync(join(workingDirectory, "src"), { recursive: true });
  mkdirSync(specDirectory, { recursive: true });
  writeFileSync(join(workingDirectory, ".claude", "settings.json"), "{}\n");
  writeFileSync(join(workingDirectory, ".devpipe.json"), "{}\n");
  return { stageName: "stage", workingDirectory, specDirectory, writeScope };
}

const denied = (reason) => assert.ok(reason !== undefined, "expected a denial");
const allowed = (reason) => assert.equal(reason, undefined);

test("bash: git push in any form is denied, other git is not", () => {
  const context = runLayout();
  denied(bashDenialReason("git push origin HEAD", context));
  denied(bashDenialReason("git -C /elsewhere push --force", context));
  denied(bashDenialReason("npm test && git push", context));
  allowed(bashDenialReason("git status && git log --oneline -5", context));
  denied(bashDenialReason("git worktree remove ../other", context));
});

test("bash: network clients are denied, package managers are not", () => {
  const context = runLayout();
  denied(bashDenialReason("curl https://example.com", context));
  denied(bashDenialReason("API=x wget -q https://example.com", context));
  denied(bashDenialReason("ssh host 'ls'", context));
  allowed(bashDenialReason("npm install && npx tsc", context));
});

test("bash: forge CLIs allow read verbs only", () => {
  const context = runLayout();
  allowed(bashDenialReason("gh pr view 3 --json title", context));
  allowed(bashDenialReason("gh api repos/a/b/issues/3", context));
  denied(bashDenialReason("gh pr create --title x", context));
  denied(bashDenialReason("gh issue comment 3 --body hi", context));
  denied(bashDenialReason("gh api -X POST repos/a/b/issues", context));
  denied(bashDenialReason("glab mr merge 4", context));
});

test("bash: rm stays inside the worktree and away from specs and git", () => {
  const context = runLayout();
  allowed(bashDenialReason("rm -rf node_modules dist", context));
  allowed(bashDenialReason(`rm -rf ${join(context.workingDirectory, "dist")}`, context));
  denied(bashDenialReason("rm -rf /", context));
  denied(bashDenialReason("rm -rf ../sibling", context));
  denied(bashDenialReason("rm -rf ~/.devpipe", context));
  denied(bashDenialReason("rm -rf $HOME/x", context));
  denied(bashDenialReason("rm -rf specs/0001-x", context));
  denied(bashDenialReason("rm specs/0001-x/review.md", context));
  denied(bashDenialReason("rm -rf .git", context));
});

test("bash: stage configuration is readable but not writable through the shell", () => {
  const context = runLayout();
  allowed(bashDenialReason("cat .devpipe.json", context));
  allowed(bashDenialReason("grep validation .devpipe.json", context));
  denied(bashDenialReason("echo '{}' > .devpipe.json", context));
  denied(bashDenialReason("sed -i.bak 's/a/b/' .claude/settings.json", context));
  denied(bashDenialReason("cp other.json .claude/settings.json", context));
});

test("write scope: spec-folder stages write only inside the spec folder", () => {
  const context = runLayout("spec-folder");
  allowed(fileWriteDenialReason("specs/0001-x/review.md", context));
  allowed(fileWriteDenialReason(join(context.specDirectory, "research.md"), context));
  denied(fileWriteDenialReason("src/a.ts", context));
  denied(fileWriteDenialReason("specs/0001-x.md", context));
});

test("write scope: merge-request also writes the one summary file", () => {
  const context = runLayout("spec-folder-and-summary");
  allowed(fileWriteDenialReason("specs/0001-x.md", context));
  allowed(fileWriteDenialReason("specs/0001-x/merge-request.md", context));
  denied(fileWriteDenialReason("specs/0002-y.md", context));
  denied(fileWriteDenialReason("README.md", context));
});

test("write scope: implement writes code and only its notes in the spec folder", () => {
  const context = runLayout("repository");
  allowed(fileWriteDenialReason("src/a.ts", context));
  allowed(fileWriteDenialReason("new-dir/new-file.ts", context));
  denied(fileWriteDenialReason(join(tmpdir(), "scratch.txt"), context));
  allowed(fileWriteDenialReason("specs/0001-x/implementation-notes.md", context));
  denied(fileWriteDenialReason("specs/0001-x/solution.md", context));
  denied(fileWriteDenialReason("/etc/hosts", context));
  denied(fileWriteDenialReason(join(context.workingDirectory, "..", "outside.txt"), context));
});

test("write scope: stage configuration and git metadata are read-only for every scope", () => {
  for (const writeScope of ["spec-folder", "spec-folder-and-summary", "spec-folder-and-tests", "repository"]) {
    const context = runLayout(writeScope);
    denied(fileWriteDenialReason(".claude/settings.json", context));
    denied(fileWriteDenialReason(".claude/settings.local.json", context));
    denied(fileWriteDenialReason(".claude/hooks/guard.sh", context));
    denied(fileWriteDenialReason(".devpipe.json", context));
    denied(fileWriteDenialReason(".git/config", context));
  }
});

test("write scope: skills stay writable so a run can improve the harness's own assets", () => {
  allowed(fileWriteDenialReason(".claude/skills/spec-authoring/SKILL.md", runLayout("repository")));
  denied(fileWriteDenialReason(".claude/skills/spec-authoring/SKILL.md", runLayout("spec-folder")));
  denied(bashDenialReason("echo x > .claude/hooks/pre.sh", runLayout("repository")));
});

test("hook: returns a PreToolUse deny for a blocked call and nothing otherwise", async () => {
  const context = runLayout("spec-folder");
  const guardrailHook = createGuardrailHook(context);
  const denial = await guardrailHook({ tool_name: "Bash", tool_input: { command: "git push" } }, "id", {});
  assert.equal(denial.hookSpecificOutput.permissionDecision, "deny");
  assert.match(denial.hookSpecificOutput.permissionDecisionReason, /devpipe guardrail: git push/);
  assert.deepEqual(await guardrailHook({ tool_name: "Write", tool_input: { file_path: "specs/0001-x/a.md" } }, "id", {}), {});
  assert.deepEqual(await guardrailHook({ tool_name: "Read", tool_input: { file_path: "/etc/hosts" } }, "id", {}), {});
  assert.equal(guardrailDenialReason("Edit", { file_path: "src/a.ts" }, context) !== undefined, true);
});

test("the deny list sees through newlines, background jobs, substitutions and wrappers", () => {
  const context = { stageName: "implement", workingDirectory: process.cwd(), specDirectory: `${process.cwd()}/specs/0001-x`, writeScope: "repository" };
  for (const command of [
    "npm test\ngit push origin HEAD",
    "cd src\ncurl https://example.com",
    "npm test & curl https://example.com",
    "(git push)",
    "{ git push; }",
    "bash -c 'git push'",
    "echo $(curl https://example.com)",
    "echo `curl https://example.com`",
    "if true; then git push; fi",
    "time git push",
    "ls | xargs -n1 curl",
  ]) {
    assert.notEqual(bashDenialReason(command, context), undefined, command);
  }
  for (const command of ["npm test 2>&1 | tail -5", "npm run build &> build.log", "git status\ngit log --oneline -3", "bash scripts/build.sh"]) {
    assert.equal(bashDenialReason(command, context), undefined, command);
  }
});

test("a stage that does not own the repository cannot change it through the shell", () => {
  const layout = (writeScope) => ({ stageName: "review", workingDirectory: process.cwd(), specDirectory: `${process.cwd()}/specs/0001-x`, writeScope });
  for (const command of [
    "git commit -am wip",
    "git -C . stash",
    "git checkout HEAD~1 -- src/pipeline.ts",
    "sed -i '' 's/a/b/' package.json",
    "echo x > src/a.ts",
    "npm test\necho x >> src/a.ts",
    "cp /tmp/a.ts src/a.ts",
    "node probe.js | tee src/out.txt",
  ]) {
    assert.match(bashDenialReason(command, layout("spec-folder")) ?? "", /never changes the repository/, command);
    assert.equal(bashDenialReason(command, layout("repository")), undefined, command);
  }
  for (const command of [
    'rg -n "\\) => \\{" src',
    "git diff abc1234 --stat",
    "git status && git log --oneline -3",
    "npm test 2>&1 | tail -20",
    "echo probe > /tmp/probe.js && node /tmp/probe.js",
    "cat > specs/0001-x/review.md",
    "cp src/pipeline.ts /tmp/pipeline.ts",
    "sed -n 1,20p src/pipeline.ts",
    "npm test > /dev/null",
  ]) {
    assert.equal(bashDenialReason(command, layout("spec-folder")), undefined, command);
  }
});
