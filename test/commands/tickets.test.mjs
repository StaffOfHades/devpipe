import { test } from "node:test";
import assert from "node:assert/strict";
import { parseTicketsDocument } from "../../dist/commands/tickets.js";

const sampleDocument =
  "# Ticket breakdown — sample\n" +
  "\n" +
  "Preamble prose that belongs to no ticket.\n" +
  "\n" +
  "## TICKET: Build the parent\n" +
  "\n" +
  "Parent body line one.\n" +
  "Parent body line two.\n" +
  "\n" +
  "## TICKET: Build the child\n" +
  "\n" +
  "Child body.\n" +
  "PARENT: Build the parent\n" +
  "RELATES: Build the parent, #42\n" +
  "CREATED: #7 https://example.com/issues/7\n";

test("sections split on TICKET headers, preamble ignored", () => {
  const sections = parseTicketsDocument(sampleDocument);
  assert.equal(sections.length, 2);
  assert.equal(sections[0].title, "Build the parent");
  assert.equal(sections[1].title, "Build the child");
});

test("body excludes marker lines, keeps prose", () => {
  const sections = parseTicketsDocument(sampleDocument);
  assert.ok(sections[0].bodyLines.join("\n").includes("Parent body line two."));
  const childBody = sections[1].bodyLines.join("\n");
  assert.ok(childBody.includes("Child body."));
  assert.ok(!childBody.includes("PARENT:"));
  assert.ok(!childBody.includes("CREATED:"));
});

test("PARENT, comma-separated RELATES, and CREATED parse into fields", () => {
  const childSection = parseTicketsDocument(sampleDocument)[1];
  assert.equal(childSection.parentReference, "Build the parent");
  assert.deepEqual(childSection.relatesReferences, ["Build the parent", "#42"]);
  assert.equal(childSection.createdReference, "#7 https://example.com/issues/7");
});

test("section without markers has no references", () => {
  const parentSection = parseTicketsDocument(sampleDocument)[0];
  assert.equal(parentSection.parentReference, undefined);
  assert.deepEqual(parentSection.relatesReferences, []);
  assert.equal(parentSection.createdReference, undefined);
});

test("document without sections parses to empty", () => {
  assert.deepEqual(parseTicketsDocument("just prose\nno tickets here\n"), []);
});
