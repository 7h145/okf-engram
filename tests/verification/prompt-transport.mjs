import assert from "node:assert/strict";

// Exercise a client's real template expander, not a reconstruction of its quoting rules.
export function verifyPromptTransport(expand) {
  const files = Array.from({ length: 256 }, (_, i) => `report ${i}.md`);
  for (const [command, expected] of [
    ["", []],
    ["ls", ["ls"]],
    ["P: docs: ls", ["P:", "docs:", "ls"]],
    ["@project @docs ls", ["@project", "@docs", "ls"]],
    ["P: @docs ls", ["P:", "@docs", "ls"]],
    ["G: @global ls", ["G:", "@global", "ls"]],
    ["P:ls", ["P:ls"]],
    ["find G: database", ["find", "G:", "database"]],
    ['ingest "docs/guide: part 1.md"', ["ingest", "docs/guide: part 1.md"]],
    ['queue "release notes.md"', ["queue", "release notes.md"]],
    ["queue release notes.md", ["queue", "release", "notes.md"]],
    ['concepts search --corpus-context project --query "two words"',
      ["concepts", "search", "--corpus-context", "project", "--query", "two words"]],
    [`queue ${files.map((file) => `"${file}"`).join(" ")}`, ["queue", ...files]],
  ]) {
    const expanded = expand(command);
    assert.match(expanded, /Strict\s+request preflight/);
    const fields = expanded.split("Engram arguments:\n")[1].trimEnd().split(/[\t\n]/);
    assert.equal(fields.pop(), "Overflow:");
    assert.equal(fields.length, 544);
    assert.deepEqual(fields.slice(0, expected.length), expected);
    assert.ok(fields.slice(expected.length).every((field) => field === ""));
  }
  assert.match(expand("arg ".repeat(544) + "extra"), /Overflow: extra\s*$/);
}
