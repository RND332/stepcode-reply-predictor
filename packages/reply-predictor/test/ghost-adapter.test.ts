import test from "node:test";
import assert from "node:assert/strict";
import type { EditorComponent } from "@step-harness/pi-tui";
import { GhostAdapter, isPriorEditor, type PriorEditor } from "../src/editor/ghost-adapter.ts";
import type { EditorHooks, OfferHost, OfferId, OfferView } from "../src/editor/contracts.ts";

const marker = "MARKER";
const cursor = "\x1b[7m \x1b[0m";

interface FakeInner extends PriorEditor {
  inputs: string[];
  showAutocomplete(value: boolean): void;
}

function fakeInner(): FakeInner {
  let text = "";
  let focused = false;
  let autocomplete = false;
  const inputs: string[] = [];
  const inner: FakeInner = {
    inputs,
    getText: () => text,
    setText: (next) => { text = next; inner.onChange?.(text); },
    handleInput: (data) => { inputs.push(data); if (data === "x") { text += "x"; inner.onChange?.(text); } },
    render: () => [`─${marker}${cursor}      `],
    invalidate: () => {},
    focused,
    getCursor: () => ({ line: 0, col: 0 }),
    isShowingAutocomplete: () => autocomplete,
    insertTextAtCursor: (next) => { text += next; inner.onChange?.(text); },
    actionHandlers: new Map(),
    addToHistory: () => {},
    getExpandedText: () => `expanded:${text}`,
    setAutocompleteProvider: () => {},
    borderColor: (value) => value,
    setPaddingX: () => {},
    setAutocompleteMaxVisible: () => {},
    showAutocomplete: (value) => { autocomplete = value; },
  };
  Object.defineProperty(inner, "focused", {
    get: () => focused,
    set: (value) => { focused = value; },
  });
  Object.defineProperty(inner, "isShowingAutocomplete", {
    value: () => autocomplete,
  });
  return inner;
}

function fixture(prepare?: (inner: FakeInner) => void) {
  const inner = fakeInner();
  prepare?.(inner);
  const mutations: string[] = [];
  const dismissed: OfferId[] = [];
  const claimed: OfferId[] = [];
  const failures: string[] = [];
  const hooks: EditorHooks = {
    current: () => null,
    isOfferCurrent: () => true,
    claim: (offerId) => { claimed.push(offerId); return "accepted"; },
    dismiss: (offerId) => { dismissed.push(offerId); },
    onDraftMutation: () => { mutations.push("draft"); },
    onEditorFailure: (code) => { failures.push(code); },
    reconcile: () => {},
  };
  const host: OfferHost = {
    setOffer: () => {},
    retireOffer: () => {},
    isOfferCurrent: hooks.isOfferCurrent,
    current: hooks.current,
    claim: hooks.claim,
    dismiss: hooks.dismiss,
    isActive: () => true,
  };
  const adapter = new GhostAdapter(inner, {
    host,
    hooks,
    isEnabled: () => true,
    matchesAction: (data, action) => data === "\t" && action === "tui.input.tab",
    matchesRaw: (data, key) => (data === "\t" && key === "tab") || (data === "\x1b" && key === "escape"),
    rightAcceptanceEnabled: true,
    measureWidth: (text) => [...text.replace(marker, "").replace(/\x1b\[[0-9;]*m/g, "")].length,
    marker,
    dim: (text) => `\x1b[2m${text}\x1b[0m`,
    requestRender: () => {},
    currentWidth: () => 20,
  });
  adapter.focused = true;
  return { inner, adapter, mutations, dismissed, claimed, failures, inputs: inner.inputs };
}

test("prior editor probe requires cursor, autocomplete, focus, insertion, and app actions", () => {
  assert.equal(isPriorEditor(fakeInner(), marker), true);
  assert.equal(isPriorEditor({ getText: () => "" }, marker), false);
  assert.equal(isPriorEditor({ ...fakeInner(), actionHandlers: undefined }, marker), false);
  assert.equal(isPriorEditor({ ...fakeInner(), render: () => ["no cursor row"] }, marker), false);
  for (const position of [{ line: NaN, col: 0 }, { line: Infinity, col: 0 }, { line: -1, col: 0 }, { line: 0, col: 0.5 }]) {
    assert.equal(isPriorEditor({ ...fakeInner(), getCursor: () => position }, marker), false);
  }
});

test("adapter forwards focus, text, history, autocomplete, padding, and appearance", () => {
  const { inner, adapter } = fixture();
  adapter.focused = true;
  assert.equal(inner.focused, true);
  adapter.setText("draft");
  assert.equal(inner.getText(), "draft");
  assert.equal(adapter.getText(), "draft");
  assert.equal(adapter.getExpandedText(), "expanded:draft");
  adapter.addToHistory?.("draft");
  adapter.setAutocompleteProvider?.({});
  adapter.setPaddingX?.(2);
  adapter.setAutocompleteMaxVisible?.(9);
  assert.equal(adapter.borderColor, inner.borderColor);
});

test("adapter composes host callbacks and reports every mutation", () => {
  const { inner, adapter, mutations } = fixture();
  const changes: string[] = [];
  const submits: string[] = [];
  adapter.onChange = (text) => { changes.push(text); };
  adapter.onSubmit = (text) => { submits.push(text); };
  inner.handleInput("x");
  assert.deepEqual(changes, ["x"]);
  assert.deepEqual(mutations, ["draft"]);
  inner.onSubmit?.("x");
  assert.deepEqual(submits, ["x"]);
  assert.deepEqual(mutations, ["draft", "draft"]);
});

test("adapter invokes a shared inner and outer callback only once", () => {
  const changes: string[] = [];
  const submits: string[] = [];
  const onChange = (text: string) => { changes.push(text); };
  const onSubmit = (text: string) => { submits.push(text); };
  const { inner, adapter } = fixture((prior) => {
    prior.onChange = onChange;
    prior.onSubmit = onSubmit;
  });
  adapter.onChange = onChange;
  adapter.onSubmit = onSubmit;
  inner.handleInput("x");
  inner.onSubmit?.("x");
  assert.deepEqual(changes, ["x"]);
  assert.deepEqual(submits, ["x"]);
});

test("adapter renders a current ghost without changing editor text", () => {
  const { adapter } = fixture();
  const offer = { offerId: 1 as OfferId, text: "ghost", generation: 1, draftEpoch: 0 } as OfferView;
  adapter.setOffer(offer);
  const rendered = adapter.render(20).join("\n");
  assert.equal(rendered.includes("ghost"), true);
  assert.equal(rendered.includes(marker), true);
  assert.equal(adapter.getText(), "");
  assert.equal(adapter.getExpandedText(), "expanded:");
});

test("adapter accepts Tab once and never submits", () => {
  const { inner, adapter, mutations, claimed } = fixture();
  const offer = { offerId: 2 as OfferId, text: "accepted", generation: 1, draftEpoch: 0 } as OfferView;
  adapter.setOffer(offer);
  adapter.render(20);
  let submits = 0;
  adapter.onSubmit = () => { submits++; };
  adapter.handleInput("\t");
  assert.deepEqual(claimed, [offer.offerId]);
  assert.equal(inner.getText(), "accepted");
  assert.equal(submits, 0);
  assert.deepEqual(mutations, ["draft"]);
});

test("autocomplete takes precedence over a committed ghost", () => {
  const { inner, adapter, claimed, inputs } = fixture();
  const offer = { offerId: 5 as OfferId, text: "ghost", generation: 1, draftEpoch: 0 } as OfferView;
  adapter.setOffer(offer);
  assert.equal(adapter.render(20).join("\n").includes("ghost"), true);
  inner.showAutocomplete(true);
  assert.equal(adapter.render(20).join("\n").includes("ghost"), false);
  adapter.handleInput("\t");
  assert.deepEqual(claimed, []);
  assert.deepEqual(inputs, ["\t"]);
  assert.equal(inner.getText(), "");
});

test("adapter dismisses Escape without interrupting or changing text", () => {
  const { inner, adapter, dismissed, mutations } = fixture();
  const offer = { offerId: 3 as OfferId, text: "ghost", generation: 1, draftEpoch: 0 } as OfferView;
  adapter.setOffer(offer);
  let interrupts = 0;
  adapter.onEscape = () => { interrupts++; };
  adapter.handleInput("\x1b");
  assert.deepEqual(dismissed, [offer.offerId]);
  assert.equal(interrupts, 0);
  assert.equal(inner.getText(), "");
  assert.deepEqual(mutations, []);
});

test("adapter delegates Escape when the ghost is hidden by width", () => {
  const { inner, adapter, dismissed, inputs, mutations } = fixture();
  const offer = { offerId: 6 as OfferId, text: "x".repeat(40), generation: 1, draftEpoch: 0 } as OfferView;
  adapter.setOffer(offer);
  assert.equal(adapter.render(20).join("\n").includes("xxxx"), false);
  adapter.handleInput("\x1b");
  assert.deepEqual(dismissed, []);
  assert.deepEqual(inputs, ["\x1b"]);
  assert.deepEqual(mutations, []);
});

test("adapter converts insertion failures into a fixed outcome", () => {
  const { inner, adapter, failures } = fixture();
  const offer = { offerId: 4 as OfferId, text: "accepted", generation: 1, draftEpoch: 0 } as OfferView;
  adapter.setOffer(offer);
  adapter.render(20);
  inner.insertTextAtCursor = () => { throw new Error("insert failed"); };
  adapter.handleInput("\t");
  assert.deepEqual(failures, ["not_clean"]);
});

test("adapter contains prior editor input failures", () => {
  const { inner, adapter, failures, inputs } = fixture();
  const offer = { offerId: 7 as OfferId, text: "ghost", generation: 1, draftEpoch: 0 } as OfferView;
  adapter.setOffer(offer);
  inner.getCursor = () => { throw new Error("PRIVATE-CURSOR-FAULT"); };
  assert.doesNotThrow(() => adapter.handleInput("x"));
  assert.deepEqual(failures, ["not_clean"]);
  assert.deepEqual(inputs, []);
});

test("adapter contains prior editor render failures", () => {
  const { inner, adapter, failures } = fixture();
  const offer = { offerId: 8 as OfferId, text: "ghost", generation: 1, draftEpoch: 0 } as OfferView;
  adapter.setOffer(offer);
  inner.render = () => { throw new Error("PRIVATE-RENDER-FAULT"); };
  assert.deepEqual(adapter.render(20), []);
  assert.deepEqual(failures, ["not_clean"]);
});

test("adapter implements the public editor component shape", () => {
  const { adapter } = fixture();
  const component: EditorComponent = adapter;
  assert.equal(typeof component.render, "function");
  assert.equal(typeof component.handleInput, "function");
  assert.equal(typeof component.invalidate, "function");
});
