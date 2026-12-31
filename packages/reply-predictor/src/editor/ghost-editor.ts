import { CustomEditor } from "@step-harness/coding-agent";
import type { KeybindingsManager } from "@step-harness/coding-agent";
import { CURSOR_MARKER, matchesKey, visibleWidth, type EditorTheme, type TUI } from "@step-harness/pi-tui";
import type { EditorHooks, OfferHost, OfferView } from "./contracts.ts";
import { GhostBehavior } from "./ghost-behavior.ts";
import { runHostPrelude } from "./key-policy.ts";

export interface GhostEditorOptions {
  readonly host: OfferHost;
  readonly hooks: EditorHooks;
  readonly isEnabled: () => boolean;
  readonly rightAcceptanceEnabled: boolean;
  readonly requestRender: () => void;
  readonly dim: (text: string) => string;
}

export class GhostEditor extends CustomEditor {
  declare onEscape?: () => void;
  declare onCtrlD?: () => void;
  declare onPasteImage?: () => void;
  declare onEmptyPaste?: () => void;
  declare onPasteImagePath?: (content: string) => boolean;
  declare canDequeue?: () => boolean;
  declare onExtensionShortcut?: (data: string) => boolean;
  private readonly behavior: GhostBehavior;
  private readonly ghostKeybindings: KeybindingsManager;
  private readonly options: GhostEditorOptions;
  constructor(tui: TUI, theme: EditorTheme, keybindings: KeybindingsManager, options: GhostEditorOptions) {
    super(tui, theme, keybindings);
    this.options = options;
    this.ghostKeybindings = keybindings;
    this.behavior = new GhostBehavior({
      host: options.host, hooks: options.hooks, isEnabled: options.isEnabled,
      matchesAction: (data, action) => keybindings.matches(data, action),
      matchesRaw: (data, key) => matchesKey(data, key), rightAcceptanceEnabled: options.rightAcceptanceEnabled,
      measureWidth: visibleWidth, marker: CURSOR_MARKER, dim: options.dim, requestRender: options.requestRender,
      currentWidth: () => tui.terminal.columns,
      surface: this,
      renderBase: (width) => super.render(width),
      setTextBase: (text) => super.setText(text),
      delegate: (data) => super.handleInput(data),
      insert: (text) => super.insertTextAtCursor(text),
      hostKeys: {
        getText: () => this.getText(), isShowingAutocomplete: () => this.isShowingAutocomplete(),
        matchesAction: (data, action) => keybindings.matches(data, action), actionHandlers: this.actionHandlers,
        delegate: (data) => super.handleInput(data),
      },
    });
  }
  override render(width: number): string[] { return this.behavior.render(width); }
  override handleInput(data: string): void {
    this.behavior.handleInput(data, () => runHostPrelude(data, {
      getText: () => this.getText(), isShowingAutocomplete: () => this.isShowingAutocomplete(),
      matchesAction: (data, action) => this.ghostKeybindings.matches(data, action), actionHandlers: this.actionHandlers,
      onExtensionShortcut: this.onExtensionShortcut, onEmptyPaste: this.onEmptyPaste,
      onPasteImagePath: this.onPasteImagePath, onPasteImage: this.onPasteImage,
      onEscape: this.onEscape, onCtrlD: this.onCtrlD, canDequeue: this.canDequeue,
      onHistoryNavigation: this.options.hooks.onDraftMutation,
      delegate: (data) => super.handleInput(data),
    }, { ignoreInterrupt: true }));
  }
  override setText(text: string): void { this.behavior.setText(text); }
  override insertTextAtCursor(text: string): void { this.behavior.insertTextAtCursor(text); }
  setOffer(offer: OfferView | null): void { this.behavior.setOffer(offer); }
  retireOffer(offerId: OfferView["offerId"]): void { this.behavior.retireOffer(offerId); }
}
