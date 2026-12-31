import test from "node:test";
import assert from "node:assert/strict";
import type { EditorComponent, EditorTheme, KeyId, TUI } from "@step-harness/pi-tui";
import type { EditorFactory, KeybindingsManager } from "@step-harness/coding-agent";
import { createEditorBridge, type GhostSurface } from "../src/editor/installation.ts";
import type { EditorBridgeContext, EditorHooks, OfferHost, OfferId, OfferView } from "../src/editor/contracts.ts";

const tui = { requestRender() {} } as unknown as TUI;
const theme = {} as EditorTheme;
const keybindings = { matches: () => false } as unknown as KeybindingsManager;
const raw = (_data: string, _key: KeyId) => false;

function hooks(): EditorHooks {
  return {
    current: () => null,
    isOfferCurrent: () => false,
    claim: () => null,
    dismiss: () => {},
    onDraftMutation: () => {},
    onEditorFailure: () => {},
    reconcile: () => {},
  };
}

function surface(): GhostSurface {
  let text = "";
  return {
    getText: () => text,
    setText: (next) => { text = next; },
    handleInput: () => {},
    render: () => [],
    invalidate: () => {},
    setOffer: () => {},
    retireOffer: () => {},
  };
}

function priorEditor(render: () => string[]): EditorFactory {
  let text = "";
  const editor = {
    getText: () => text,
    setText: (next: string) => { text = next; },
    handleInput: () => {},
    render,
    invalidate: () => {},
    focused: false,
    getCursor: () => ({ line: 0, col: 0 }),
    isShowingAutocomplete: () => false,
    actionHandlers: new Map<string, () => void>(),
    insertTextAtCursor: (next: string) => { text += next; },
  };
  return () => editor;
}

function fakeUi(initial?: EditorFactory) {
  let current = initial;
  let sets = 0;
  const ctx: EditorBridgeContext = {
    ui: {
      getEditorText: () => "",
      getEditorComponent: () => current,
      setEditorComponent: (factory) => {
        sets++;
        current = factory;
        if (factory) factory(tui, theme, keybindings);
      },
      theme: { fg: (_color, text) => text },
    },
  };
  return {
    ctx,
    get current() { return current; },
    get sets() { return sets; },
    setForeign(factory: EditorFactory) { current = factory; },
  };
}

function bridge(createNative: () => GhostSurface = surface) {
  return createEditorBridge({
    createNative: () => createNative(),
    measureWidth: (text) => [...text].length,
    marker: "MARKER",
    matchesRaw: raw,
  });
}

test("editor bridge installs one stable factory and restores it once", () => {
  const ui = fakeUi();
  const editor = bridge();
  const installed = editor.install(ui.ctx, hooks());
  assert(installed);
  assert.equal(installed.host.isActive(), true);
  const factory = ui.current;
  assert(factory);
  assert.equal(editor.install(ui.ctx, hooks()), installed);
  assert.equal(ui.sets, 1);
  installed.restore(ui.ctx);
  assert.equal(ui.current, undefined);
  assert.equal(installed.host.isActive(), false);
  assert.equal(ui.sets, 2);
  assert.notEqual(ui.current, factory);
});

test("editor bridge never overwrites a later foreign factory", () => {
  const ui = fakeUi();
  const editor = bridge();
  const installed = editor.install(ui.ctx, hooks());
  assert(installed);
  const foreign: EditorFactory = () => surface();
  ui.setForeign(foreign);
  assert.equal(installed.host.isActive(), false);
  installed.restore(ui.ctx);
  assert.equal(ui.current, foreign);
});

test("editor bridge stays inert after a foreign takeover across disable and re-enable", () => {
  const ui = fakeUi();
  const editor = bridge();
  const installed = editor.install(ui.ctx, hooks());
  assert(installed);
  let foreignCalls = 0;
  const foreign: EditorFactory = () => { foreignCalls++; return surface(); };
  ui.setForeign(foreign);
  assert.equal(installed.host.isActive(), false);
  installed.restore(ui.ctx);
  assert.equal(ui.current, foreign);
  assert.equal(editor.install(ui.ctx, hooks()), undefined);
  assert.equal(ui.current, foreign);
  assert.equal(foreignCalls, 0);
});

test("editor bridge fails closed and restores after a factory exception", () => {
  const ui = fakeUi();
  const editor = bridge(() => { throw new Error("factory failed"); });
  assert.equal(editor.install(ui.ctx, hooks()), undefined);
  assert.equal(ui.current, undefined);
});

test("editor bridge rejects an incomplete prior editor and restores it", () => {
  const incomplete = (() => ({ getText: () => "" })) as unknown as EditorFactory;
  const ui = fakeUi(incomplete);
  const editor = bridge();
  assert.equal(editor.install(ui.ctx, hooks()), undefined);
  assert.equal(ui.current, incomplete);
});

test("editor bridge rejects a prior editor without a renderable cursor row", () => {
  const prior = priorEditor(() => ["no cursor row"]);
  const ui = fakeUi(prior);
  const editor = bridge();
  assert.equal(editor.install(ui.ctx, hooks()), undefined);
  assert.equal(ui.current, prior);
});

test("editor bridge tolerates a host reset before restoration", () => {
  const ui = fakeUi();
  const editor = bridge();
  const installed = editor.install(ui.ctx, hooks());
  assert(installed);
  ui.setForeign(undefined as unknown as EditorFactory);
  installed.restore(ui.ctx);
  assert.equal(ui.current, undefined);
});