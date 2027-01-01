import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { test } from "node:test";

// Lowest first: a folder imports from itself and from the folders before it, type imports
// included. A folder missing from this list fails the test, so a new one has to be placed.
const sourceFoldersLowestFirst = [
  "platform",
  "specification",
  "tdd",
  "forge",
  "tracker",
  "agent",
  "stage",
  "routing",
  "run",
  "pipeline",
  "commands",
];

const sourceDirectory = new URL("../../src/", import.meta.url);
const sourceFilePaths = readdirSync(sourceDirectory, { recursive: true }).filter((relativePath) => relativePath.endsWith(".ts"));

function importedSourcePaths(sourceFilePath) {
  const sourceText = readFileSync(new URL(sourceFilePath, sourceDirectory), "utf8");
  return [...sourceText.matchAll(/(?:from |import\()"(\.[^"]+)\.js"/g)].map((importMatch) =>
    normalize(join(dirname(sourceFilePath), `${importMatch[1]}.ts`)),
  );
}

const folderOf = (sourceFilePath) => (sourceFilePath.includes("/") ? sourceFilePath.split("/")[0] : undefined);

test("every source folder is placed in the layer order, and the only files outside a folder are the entry and the flag parser", () => {
  const foldersFound = new Set(sourceFilePaths.map(folderOf).filter((folderName) => folderName !== undefined));
  assert.deepEqual([...foldersFound].sort(), [...sourceFoldersLowestFirst].sort());
  assert.deepEqual(sourceFilePaths.filter((sourceFilePath) => folderOf(sourceFilePath) === undefined).sort(), [
    "commandLine.ts",
    "index.ts",
  ]);
});

test("no source folder imports from a folder above it", () => {
  const upwardImports = [];
  for (const sourceFilePath of sourceFilePaths) {
    const importerFolder = folderOf(sourceFilePath);
    if (importerFolder === undefined) continue;
    for (const importedPath of importedSourcePaths(sourceFilePath)) {
      const importedFolder = folderOf(importedPath);
      if (
        importedFolder === undefined ||
        sourceFoldersLowestFirst.indexOf(importedFolder) > sourceFoldersLowestFirst.indexOf(importerFolder)
      ) {
        upwardImports.push(`${sourceFilePath} imports ${importedPath}`);
      }
    }
  }
  assert.deepEqual(upwardImports, []);
});

test("the flag parser imports no source file", () => {
  assert.deepEqual(importedSourcePaths("commandLine.ts"), []);
});

test("every import between source files names a file that exists", () => {
  for (const sourceFilePath of sourceFilePaths) {
    for (const importedPath of importedSourcePaths(sourceFilePath)) {
      assert.ok(sourceFilePaths.includes(importedPath), `${sourceFilePath} imports ${importedPath}`);
    }
  }
});
