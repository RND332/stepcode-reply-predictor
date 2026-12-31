import type { EditorComponent } from "@step-harness/pi-tui";
import type { AppKeybinding } from "@step-harness/coding-agent";
import type { Keybinding, KeyId } from "@step-harness/pi-tui";
import type { EditorHooks, OfferHost, OfferView } from "./contracts.ts";
import { GhostBehavior, type GhostSurface } from "./ghost-behavior.ts";
import { runHostPrelude } from "./key-policy.ts";
import { hasCursorRow } from "./ghost-render.ts";

export interface CursorPosition { line: number; col: number }
export interface PriorEditor extends GhostSurface, EditorComponent {
  invalidate(): void;
  onChange?: (text: string) => void;
  onSubmit?: (text: string) => void;
  actionHandlers: Map<string, () => void>;
  insertTextAtCursor(text: string): void;
  addToHistory?(text: string): void;
  getExpandedText?(): string;
  setAutocompleteProvider?(provider: unknown): void;
  borderColor?: (text: string) => string;
  setPaddingX?(padding: number): void;
  setAutocompleteMaxVisible?(max: number): void;
  onEscape?: () => void;
  onCtrlD?: () => void;
  onPasteImage?: () => void;
  onEmptyPaste?: () => void;
  onPasteImagePath?: (content: string) => boolean;
  canDequeue?: () => boolean;
  onExtensionShortcut?: (data: string) => boolean;
}

export function isPriorEditor(value: unknown, marker: string): value is PriorEditor {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  const methods = ["getText", "setText", "handleInput", "render", "invalidate", "insertTextAtCursor", "getCursor", "isShowingAutocomplete"];
  if (!methods.every((name) => typeof candidate[name] === "function")) return false;
  if (!("focused" in candidate) || !(candidate.actionHandlers instanceof Map)) return false;
  const cursor = candidate.getCursor;
  if (typeof cursor !== "function") return false;
  const position: unknown = cursor.call(value);
  if (typeof position !== "object" || position === null || !("line" in position) || !("col" in position) ||
      typeof position.line !== "number" || !Number.isSafeInteger(position.line) || position.line < 0 ||
      typeof position.col !== "number" || !Number.isSafeInteger(position.col) || position.col < 0) return false;
  const focused = candidate.focused;
  try {
    candidate.focused = true;
    const rendered = candidate.render;
    if (typeof rendered !== "function") return false;
    return hasCursorRow(rendered.call(value, 80), marker);
  } catch { return false; }
  finally { candidate.focused = focused; }
}

export interface GhostAdapterOptions {
  readonly host: OfferHost;
  readonly hooks: EditorHooks;
  readonly isEnabled: () => boolean;
  readonly matchesAction: (data: string, action: Keybinding | AppKeybinding) => boolean;
  readonly matchesRaw: (data: string, key: KeyId) => boolean;
  readonly rightAcceptanceEnabled: boolean;
  readonly measureWidth: (text: string) => number;
  readonly marker: string;
  readonly dim: (text: string) => string;
  readonly requestRender: () => void;
  readonly currentWidth: () => number;
}

export class GhostAdapter implements PriorEditor {
  private readonly behavior: GhostBehavior;
  private innerOnChange: ((text: string) => void) | undefined;
  private innerOnSubmit: ((text: string) => void) | undefined;
  private outerOnChange: ((text: string) => void) | undefined;
  private outerOnSubmit: ((text: string) => void) | undefined;
  readonly actionHandlers: Map<string, () => void>;
  readonly inner: PriorEditor;
  private readonly options: GhostAdapterOptions;
  constructor(inner: PriorEditor, options: GhostAdapterOptions) {
    this.inner = inner;
    this.options = options;
    this.actionHandlers = inner.actionHandlers;
    this.innerOnChange = inner.onChange;
    this.innerOnSubmit = inner.onSubmit;
    inner.onChange = (text) => {
      options.hooks.onDraftMutation();
      const called = new Set<((value: string) => void)>();
      for (const callback of [this.innerOnChange, this.outerOnChange]) {
        if (!callback || called.has(callback)) continue;
        called.add(callback);
        callback(text);
      }
    };
    inner.onSubmit = (text) => {
      options.hooks.onDraftMutation();
      const called = new Set<((value: string) => void)>();
      for (const callback of [this.innerOnSubmit, this.outerOnSubmit]) {
        if (!callback || called.has(callback)) continue;
        called.add(callback);
        callback(text);
      }
    };
    this.behavior = new GhostBehavior({
      ...options,
      surface: inner,
      renderBase: (width) => inner.render(width),
      setTextBase: (text) => inner.setText(text),
      delegate: (data) => inner.handleInput(data),
      insert: (text) => inner.insertTextAtCursor(text),
      hostKeys: {
        getText: () => inner.getText(), isShowingAutocomplete: () => inner.isShowingAutocomplete(),
        matchesAction: options.matchesAction, actionHandlers: this.actionHandlers,
        get onExtensionShortcut() { return inner.onExtensionShortcut; },
        get onEmptyPaste() { return inner.onEmptyPaste; },
        get onPasteImagePath() { return inner.onPasteImagePath; },
        get onPasteImage() { return inner.onPasteImage; },
        get onEscape() { return inner.onEscape; },
        get onCtrlD() { return inner.onCtrlD; },
        get canDequeue() { return inner.canDequeue; },
        delegate: (data) => inner.handleInput(data),
      },
    });
  }
  get focused(): boolean { return this.inner.focused; }
  set focused(value: boolean) { this.inner.focused = value; }
  get onChange(): ((text: string) => void) | undefined { return this.outerOnChange; }
  set onChange(value: ((text: string) => void) | undefined) { this.outerOnChange = value; }
  get onSubmit(): ((text: string) => void) | undefined { return this.outerOnSubmit; }
  set onSubmit(value: ((text: string) => void) | undefined) { this.outerOnSubmit = value; }
  getText(): string { return this.inner.getText(); }
  getExpandedText(): string { return this.inner.getExpandedText?.() ?? this.inner.getText(); }
  setText(text: string): void { this.behavior.setText(text); }
  insertTextAtCursor(text: string): void { this.behavior.insertTextAtCursor(text); }
  handleInput(data: string): void {
    this.behavior.handleInput(data, () => runHostPrelude(data, {
      getText: () => this.inner.getText(), isShowingAutocomplete: () => this.inner.isShowingAutocomplete(),
      matchesAction: this.options.matchesAction, actionHandlers: this.actionHandlers,
      onExtensionShortcut: this.onExtensionShortcut, onEmptyPaste: this.onEmptyPaste,
      onPasteImagePath: this.onPasteImagePath, onPasteImage: this.onPasteImage,
      onEscape: this.onEscape, onCtrlD: this.onCtrlD, canDequeue: this.canDequeue,
      onHistoryNavigation: this.options.hooks.onDraftMutation,
      delegate: (data) => this.inner.handleInput(data),
    }, { ignoreInterrupt: true }));
  }
  render(width: number): string[] { return this.behavior.render(width); }
  invalidate(): void { this.inner.invalidate(); }
  getCursor(): CursorPosition { return this.inner.getCursor(); }
  isShowingAutocomplete(): boolean { return this.inner.isShowingAutocomplete(); }
  setOffer(offer: OfferView | null): void { this.behavior.setOffer(offer); }
  retireOffer(offerId: OfferView["offerId"]): void { this.behavior.retireOffer(offerId); }
  addToHistory(text: string): void { this.inner.addToHistory?.(text); }
  setAutocompleteProvider(provider: unknown): void { this.inner.setAutocompleteProvider?.(provider); }
  get borderColor(): ((text: string) => string) | undefined { return this.inner.borderColor; }
  set borderColor(value: ((text: string) => string) | undefined) { this.inner.borderColor = value; }
  setPaddingX(padding: number): void { this.inner.setPaddingX?.(padding); }
  setAutocompleteMaxVisible(max: number): void { this.inner.setAutocompleteMaxVisible?.(max); }
  get onEscape(): (() => void) | undefined { return this.inner.onEscape; }
  set onEscape(value: (() => void) | undefined) { this.inner.onEscape = value; }
  get onCtrlD(): (() => void) | undefined { return this.inner.onCtrlD; }
  set onCtrlD(value: (() => void) | undefined) { this.inner.onCtrlD = value; }
  get onPasteImage(): (() => void) | undefined { return this.inner.onPasteImage; }
  set onPasteImage(value: (() => void) | undefined) { this.inner.onPasteImage = value; }
  get onEmptyPaste(): (() => void) | undefined { return this.inner.onEmptyPaste; }
  set onEmptyPaste(value: (() => void) | undefined) { this.inner.onEmptyPaste = value; }
  get onPasteImagePath(): ((content: string) => boolean) | undefined { return this.inner.onPasteImagePath; }
  set onPasteImagePath(value: ((content: string) => boolean) | undefined) { this.inner.onPasteImagePath = value; }
  get canDequeue(): (() => boolean) | undefined { return this.inner.canDequeue; }
  set canDequeue(value: (() => boolean) | undefined) { this.inner.canDequeue = value; }
  get onExtensionShortcut(): ((data: string) => boolean) | undefined { return this.inner.onExtensionShortcut; }
  set onExtensionShortcut(value: ((data: string) => boolean) | undefined) { this.inner.onExtensionShortcut = value; }
}
