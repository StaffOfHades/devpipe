// The placeholder token is matched ignoring case, `_` and `-`, so devpipeTddStub (a JS
// identifier) and DevpipeTddStub (a Ruby constant) name the same thing as devpipe-tdd-stub.
export const tddStubToken = "devpipe_tdd_stub";
export const normalizedTddStubToken = "devpipetddstub";

export function normalizedForTokenMatch(text: string): string {
  return text.toLowerCase().replace(/[_-]/g, "");
}

export function isTddStubPath(relativePath: string): boolean {
  return normalizedForTokenMatch(relativePath).includes(normalizedTddStubToken);
}

// AC2: `test` in any folder or file name covers node:test's default globs and jest's
// __tests__ and .test. files; a spec folder, _spec.rb and .spec.<js|ts> cover the RSpec,
// jest and vitest defaults. Permissive by construction (`latest/` passes) — the rule keeps
// the stage out of production code by habit, the red check and review do the rest.
export function isTddWritablePath(relativePath: string): boolean {
  const pathSegments = relativePath.split(/[\\/]/).filter((segment) => segment !== "" && segment !== ".");
  if (pathSegments.length === 0) return false;
  const fileName = pathSegments[pathSegments.length - 1];
  return (
    pathSegments.some((segment) => /test/i.test(segment)) ||
    isTddStubPath(relativePath) ||
    pathSegments.slice(0, -1).includes("spec") ||
    fileName.endsWith("_spec.rb") ||
    /\.spec\.[cm]?[jt]sx?$/.test(fileName)
  );
}
