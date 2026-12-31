import test from "node:test";
import assert from "node:assert/strict";
import { classifyGhostKey, runHostPrelude, type HostKeySurface } from "../src/editor/key-policy.ts";

const raw = (data: string, key: string) => data === key || (key === "tab" && data === "\t") || (key === "right" && data === "\x1b[C") || (key === "escape" && data === "\x1b");
const input = { matchesAction: (data: string, action: string) => action === "tui.input.tab" ? data === "\t" : action === "tui.editor.cursorRight" && ["\x1b[C", "\x06"].includes(data), matchesRaw: raw, rightAcceptanceEnabled: true };

test("ghost keys require host precedence and unmodified raw keys", () => {
  assert.equal(classifyGhostKey("\t", input), "accept");
  assert.equal(classifyGhostKey("\x1b[C", input), "accept");
  assert.equal(classifyGhostKey("\x1b", input), "dismiss");
  for (const key of ["\r", "\x1b[Z", "\x1b[9;2u", "\x1b[1;3C", "\x06"]) assert.equal(classifyGhostKey(key, input), "delegate", key);
  assert.equal(classifyGhostKey("\x1b[C", { ...input, rightAcceptanceEnabled: false }), "delegate");
});

test("host prelude gives shortcuts, paste, clipboard, exit, dequeue, history, and app actions precedence", () => {
  const calls: string[] = [];
  let historyMutations = 0;
  const surface: HostKeySurface = {
    getText: () => "", isShowingAutocomplete: () => false, matchesAction: (data, action) => data === action,
    onExtensionShortcut: (data) => { if (data === "shortcut") { calls.push(`extension:${data}`); return true; } return false; },
    onEmptyPaste: () => { calls.push("empty-paste"); }, onPasteImagePath: () => { calls.push("image-path"); return true; },
    onPasteImage: () => { calls.push("image"); }, onCtrlD: () => { calls.push("exit"); },
    canDequeue: () => true, actionHandlers: new Map([["app.message.dequeue", () => { calls.push("dequeue"); }], ["app.model.select", () => { calls.push("action"); }]]),
    onHistoryNavigation: () => { historyMutations++; },
    delegate: (data) => { calls.push(`delegate:${data}`); },
  };
  assert.equal(runHostPrelude("shortcut", surface), true);
  assert.equal(runHostPrelude("\x1b[200~\x1b[201~", surface), true);
  assert.equal(runHostPrelude("\x1b[200~image\x1b[201~", surface), true);
  assert.equal(runHostPrelude("app.clipboard.pasteImage", surface), true);
  assert.equal(runHostPrelude("app.exit", surface), true);
  assert.equal(runHostPrelude("app.message.dequeue", surface), true);
  assert.equal(runHostPrelude("tui.editor.historyPrevious", surface), true);
  assert.equal(runHostPrelude("app.model.select", surface), true);
  assert.equal(runHostPrelude("\t", surface), false);
  assert.deepEqual(calls, ["extension:shortcut", "empty-paste", "image-path", "image", "exit", "dequeue", "delegate:tui.editor.historyPrevious", "action"]);
  assert.equal(historyMutations, 1);
});
