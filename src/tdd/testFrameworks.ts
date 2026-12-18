import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export type TestFramework = "node:test" | "jest" | "vitest" | "rspec";

interface PackageManifest {
  scripts?: Record<string, unknown>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  jest?: { testRunner?: unknown };
}

// test.failing exists only in jest-circus, the default runner since jest 27; an explicit
// jasmine runner rules jest out.
function jestRunsOnCircus(dependencies: Record<string, string>, manifest: PackageManifest): boolean {
  if (typeof manifest.jest?.testRunner === "string" && /jasmine/.test(manifest.jest.testRunner)) return false;
  if ("jest-circus" in dependencies) return true;
  const jestMajorVersion = Number(/(\d+)/.exec(dependencies.jest ?? "")?.[1] ?? 0);
  return jestMajorVersion >= 27;
}

export function detectTestFrameworks(repositoryDirectory: string): TestFramework[] {
  const detectedFrameworks: TestFramework[] = [];
  const manifestPath = join(repositoryDirectory, "package.json");
  if (existsSync(manifestPath)) {
    let manifest: PackageManifest = {};
    try {
      manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as PackageManifest;
    } catch {}
    const dependencies = { ...manifest.dependencies, ...manifest.devDependencies };
    const scriptText = Object.values(manifest.scripts ?? {})
      .filter((script): script is string => typeof script === "string")
      .join("\n");
    if (/\bnode\b[^&|;\n]*\s--test\b/.test(scriptText)) detectedFrameworks.push("node:test");
    if (("jest" in dependencies || "jest-circus" in dependencies) && jestRunsOnCircus(dependencies, manifest)) {
      detectedFrameworks.push("jest");
    }
    if ("vitest" in dependencies) detectedFrameworks.push("vitest");
  }
  const gemLockPath = join(repositoryDirectory, "Gemfile.lock");
  if (existsSync(gemLockPath) && /^\s+rspec-rails\b/m.test(readFileSync(gemLockPath, "utf8"))) detectedFrameworks.push("rspec");
  return detectedFrameworks;
}
