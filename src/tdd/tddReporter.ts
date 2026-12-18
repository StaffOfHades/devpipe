// A node:test reporter the tdd red check injects through NODE_OPTIONS (specs/0025): one JSON
// line per test result, read by file and line. Node documents the spec and TAP reporters'
// text as unstable, so the event stream is the only per-test result the check relies on.

// The injected flags are for the top-level runner only. Inherited by descendants, a test that
// spawns its own `node --test` (devpipe's suite does) would load this reporter again and write
// into the same results file. The runner loads reporters before it spawns test files (probed
// on Node 24.19), so putting the pre-injection value back here scopes the flags to this process.
export const inheritedNodeOptionsVariable = "DEVPIPE_TDD_INHERITED_NODE_OPTIONS";
const inheritedNodeOptions = process.env[inheritedNodeOptionsVariable];
if (inheritedNodeOptions !== undefined) {
  if (inheritedNodeOptions === "") delete process.env.NODE_OPTIONS;
  else process.env.NODE_OPTIONS = inheritedNodeOptions;
  delete process.env[inheritedNodeOptionsVariable];
}

interface NodeTestEvent {
  type: string;
  data?: {
    name?: string;
    file?: string;
    line?: number;
    nesting?: number;
    todo?: string | boolean;
    skip?: string | boolean;
    details?: { type?: string };
  };
}

export interface NodeTestResultLine {
  outcome: "pass" | "fail";
  name: string;
  file: string | undefined;
  line: number | undefined;
  nesting: number;
  todo: boolean;
  skip: boolean;
  suite: boolean;
}

export default async function* tddResultsReporter(source: AsyncIterable<NodeTestEvent>): AsyncGenerator<string> {
  for await (const event of source) {
    if (event.type !== "test:pass" && event.type !== "test:fail") continue;
    const eventData = event.data ?? {};
    const resultLine: NodeTestResultLine = {
      outcome: event.type === "test:pass" ? "pass" : "fail",
      name: eventData.name ?? "",
      file: eventData.file,
      line: eventData.line,
      nesting: eventData.nesting ?? 0,
      todo: eventData.todo !== undefined && eventData.todo !== false,
      skip: eventData.skip !== undefined && eventData.skip !== false,
      suite: eventData.details?.type === "suite",
    };
    yield `${JSON.stringify(resultLine)}\n`;
  }
}
