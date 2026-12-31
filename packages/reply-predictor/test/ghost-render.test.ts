import test from "node:test";
import assert from "node:assert/strict";
import { renderGhost } from "../src/editor/ghost-render.ts";

const marker = "\x1b_pi_cursor\x1b\\";
const cursor = "\x1b[7m \x1b[0m";
const width = (text: string) => [...text.replace(marker, "").replace(/\x1b\[[0-9;]*m/g, "")].reduce((total, char) => total + (char === "界" ? 2 : 1), 0);

test("ghost render preserves marker and fake cursor, fits exactly, and never truncates", () => {
  const lines = [`─${marker}${cursor}  `];
  const original = [...lines];
  const exact = renderGhost(lines, 5, "abc", width, marker);
  assert.equal(exact.kind, "rendered");
  if (exact.kind !== "rendered") return;
  assert.equal(exact.lines[0], `─${marker}${cursor}abc`);
  assert.equal(exact.lines[0]?.includes(marker), true);
  assert.deepEqual(lines, original);
  assert.deepEqual(renderGhost(lines, 4, "abc", width, marker), { kind: "hidden" });
  assert.deepEqual(renderGhost(lines, 7, "界界界", width, marker), { kind: "hidden" });
  assert.deepEqual(renderGhost([`${marker}${cursor}│xxxxxx  `], 10, "abc", width, marker), { kind: "hidden" });
  const unicode = renderGhost(["─".repeat(20), `${marker}${cursor}       `], 8, "界界", width, marker);
  assert.equal(unicode.kind, "rendered");
});

test("ghost render rejects missing, duplicate, and malformed cursor rows", () => {
  for (const lines of [[], ["no marker"], [`${marker}${cursor}`, `${marker}${cursor}`], [`${marker}x`]]) {
    assert.deepEqual(renderGhost(lines, 80, "ghost", width, marker), { kind: "hidden" });
  }
});
