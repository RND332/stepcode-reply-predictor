import type { AppKeybinding } from "@step-harness/coding-agent";
import type { Keybinding, KeyId } from "@step-harness/pi-tui";

export type GhostKeyAction = "delegate" | "dismiss" | "accept";

export interface GhostKeyInput {
  readonly matchesAction: (data: string, action: Keybinding | AppKeybinding) => boolean;
  readonly matchesRaw: (data: string, key: KeyId) => boolean;
  readonly rightAcceptanceEnabled: boolean;
}

export function classifyGhostKey(data: string, input: GhostKeyInput): GhostKeyAction {
  if (input.matchesRaw(data, "escape")) return "dismiss";
  if (input.matchesAction(data, "tui.input.tab") && input.matchesRaw(data, "tab")) return "accept";
  if (input.rightAcceptanceEnabled && input.matchesAction(data, "tui.editor.cursorRight") && input.matchesRaw(data, "right")) return "accept";
  return "delegate";
}

export interface HostKeySurface {
  getText(): string;
  isShowingAutocomplete(): boolean;
  matchesAction(data: string, action: Keybinding | AppKeybinding): boolean;
  onExtensionShortcut?: (data: string) => boolean;
  onEmptyPaste?: () => void;
  onPasteImagePath?: (content: string) => boolean;
  onPasteImage?: () => void;
  onEscape?: () => void;
  onCtrlD?: () => void;
  canDequeue?: () => boolean;
  actionHandlers: Map<string, () => void>;
  onHistoryNavigation?: () => void;
  delegate(data: string): void;
}

function isAppAction(action: string): action is AppKeybinding {
  return action.startsWith("app.");
}

export function runHostPrelude(data: string, host: HostKeySurface, options: { readonly ignoreInterrupt?: boolean } = {}): boolean {
  if (host.onExtensionShortcut?.(data)) return true;
  if (data.startsWith("\x1b[200~") && data.endsWith("\x1b[201~")) {
    const content = data.slice(6, -6);
    if (content.length === 0) {
      if (host.onEmptyPaste) { host.onEmptyPaste(); return true; }
    } else if (host.onPasteImagePath?.(content)) return true;
  }
  if (host.matchesAction(data, "app.clipboard.pasteImage")) { host.onPasteImage?.(); return true; }
  if (!options.ignoreInterrupt && host.matchesAction(data, "app.interrupt")) {
    if (!host.isShowingAutocomplete()) {
      const handler = host.onEscape ?? host.actionHandlers.get("app.interrupt");
      if (handler) { handler(); return true; }
    }
    host.delegate(data);
    return true;
  }
  if (host.matchesAction(data, "app.exit") && host.getText().length === 0) {
    const handler = host.onCtrlD ?? host.actionHandlers.get("app.exit");
    if (handler) { handler(); return true; }
  }
  if (host.matchesAction(data, "app.message.dequeue") && host.canDequeue?.()) {
    const handler = host.actionHandlers.get("app.message.dequeue");
    if (handler) { handler(); return true; }
  }
  if (host.matchesAction(data, "tui.editor.historyPrevious") || host.matchesAction(data, "tui.editor.historyNext")) {
    host.onHistoryNavigation?.();
    host.delegate(data);
    return true;
  }
  for (const [action, handler] of host.actionHandlers) {
    if (action === "app.message.dequeue" && host.canDequeue) continue;
    if (action !== "app.interrupt" && action !== "app.exit" && isAppAction(action) && host.matchesAction(data, action)) { handler(); return true; }
  }
  return false;
}
