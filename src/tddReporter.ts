// A node:test reporter the tdd red check injects through NODE_OPTIONS (specs/0025): one JSON
// line per test result, read by file and line. Node documents the spec and TAP reporters'
// text as unstable, so the event stream is the only per-test result the check relies on.
interface NodeTestEvent {
  type: string;
  data?: {
    name?: string;
    file?: string;
    line?: number;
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
      todo: eventData.todo !== undefined && eventData.todo !== false,
      skip: eventData.skip !== undefined && eventData.skip !== false,
      suite: eventData.details?.type === "suite",
    };
    yield `${JSON.stringify(resultLine)}\n`;
  }
}
