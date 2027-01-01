// Guards that turn an unknown value — parsed JSON, a caught error, a hook's input — into a
// checked type, so a read at a boundary needs no cast.

export type UnknownRecord = Record<string, unknown>;

export function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isOneOf<Member extends string | number>(members: readonly Member[], candidate: unknown): candidate is Member {
  return members.some((member) => member === candidate);
}

// Object.keys typed by the object's own declared keys: for a literal table, never for a value
// that may carry more keys than its type names.
export function keysOf<Table extends object>(table: Table): (keyof Table & string)[] {
  return Object.keys(table) as (keyof Table & string)[];
}

export function stringField(record: UnknownRecord, fieldName: string): string | undefined {
  const fieldValue = record[fieldName];
  return typeof fieldValue === "string" ? fieldValue : undefined;
}

// JSON text whose top level has to be an object (a config file, a log line): throws on a syntax
// error and on any other top-level value, so a caller's one catch covers both.
export function parseJsonRecord(jsonText: string): UnknownRecord {
  const parsedValue: unknown = JSON.parse(jsonText);
  if (!isRecord(parsedValue)) throw new Error("the JSON holds no object at its top level");
  return parsedValue;
}

export function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

// A failed execSync / execFileSync carries the child's output on the thrown error; any other
// thrown value reads as empty output.
export function childFailureOutput(childError: unknown): { standardOutput: string; standardError: string } {
  const outputOf = (stream: unknown): string => (typeof stream === "string" || Buffer.isBuffer(stream) ? stream.toString() : "");
  if (!isRecord(childError)) return { standardOutput: "", standardError: "" };
  return { standardOutput: outputOf(childError.stdout), standardError: outputOf(childError.stderr) };
}
