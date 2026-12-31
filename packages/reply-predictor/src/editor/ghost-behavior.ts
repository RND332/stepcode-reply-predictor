import type { AppKeybinding } from "@step-harness/coding-agent";
import type { Keybinding, KeyId } from "@step-harness/pi-tui";
import type { EditorHooks, OfferHost, OfferView } from "./contracts.ts";
import { classifyGhostKey, type HostKeySurface } from "./key-policy.ts";
import { renderGhost } from "./ghost-render.ts";

export interface GhostSurface {
  getText(): string;
  focused: boolean;
  getCursor(): { line: number; col: number };
  isShowingAutocomplete(): boolean;
  render(width: number): string[];
  handleInput(data: string): void;
  setText(text: string): void;
  insertTextAtCursor(text: string): void;
}

export interface GhostBehaviorOptions {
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
  readonly surface: GhostSurface;
  readonly renderBase: (width: number) => string[];
  readonly setTextBase: (text: string) => void;
  readonly delegate: (data: string) => void;
  readonly insert: (text: string) => void;
  readonly hostKeys: HostKeySurface;
}

export class GhostBehavior {
  private offer: OfferView | null = null;
  private readonly options: GhostBehaviorOptions;
  constructor(options: GhostBehaviorOptions) { this.options = options; }

  setOffer(offer: OfferView | null): void { this.offer = offer; this.options.requestRender(); }
  retireOffer(offerId: OfferView["offerId"]): void { if (this.offer?.offerId === offerId) this.offer = null; }
  private fail(): void {
    try { this.options.hooks.onEditorFailure("not_clean"); } catch {}
  }
  private valid(offer: OfferView): boolean {
    return this.options.host.isActive() && this.options.isEnabled() && this.options.hooks.isOfferCurrent(offer.offerId);
  }
  private ready(offer: OfferView): boolean {
    return this.valid(offer) && this.options.surface.getText() === "" && this.options.surface.focused &&
      this.options.surface.getCursor().line === 0 && this.options.surface.getCursor().col === 0 && !this.options.surface.isShowingAutocomplete();
  }
  private fits(offer: OfferView): boolean {
    const width = this.options.currentWidth();
    const base = this.options.renderBase(width);
    return renderGhost(base, width, this.options.dim(offer.text), this.options.measureWidth, this.options.marker).kind === "rendered";
  }
  private delegateWithoutRetirement(data: string): void {
    const before = this.options.surface.getText();
    this.options.hostKeys.delegate(data);
    if (this.options.surface.getText() !== before) this.options.hooks.onDraftMutation();
  }
  render(width: number): string[] {
    let lines: string[] = [];
    try {
      this.options.hooks.reconcile();
      lines = this.options.renderBase(width);
      const offer = this.offer;
      if (!offer) return lines;
      if (!this.ready(offer)) return lines;
      const result = renderGhost(lines, width, this.options.dim(offer.text), this.options.measureWidth, this.options.marker);
      return result.kind === "rendered" ? [...result.lines] : lines;
    } catch {
      this.fail();
      return lines;
    }
  }
  handleInput(data: string, prelude: () => boolean): void {
    try {
      this.options.hooks.reconcile();
      const offer = this.offer;
      if (!offer || !this.ready(offer)) { this.options.hooks.onDraftMutation(); this.options.hostKeys.delegate(data); return; }
      if (prelude()) return;
      if (this.options.surface.isShowingAutocomplete()) { this.options.hooks.onDraftMutation(); this.options.hostKeys.delegate(data); return; }
      const action = classifyGhostKey(data, this.options);
      if (action === "dismiss") {
        if (this.fits(offer)) this.options.hooks.dismiss(offer.offerId);
        else this.delegateWithoutRetirement(data);
        return;
      }
      if (action === "accept") {
        const text = this.fits(offer) ? this.options.hooks.claim(offer.offerId) : null;
        if (text === null) {
          this.delegateWithoutRetirement(data);
          return;
        }
        try { this.options.insert(text); } catch { this.fail(); return; }
        this.options.requestRender();
        return;
      }
      this.options.hooks.onDraftMutation();
      this.options.hostKeys.delegate(data);
    } catch { this.fail(); }
  }
  setText(text: string): void {
    try {
      this.options.hooks.onDraftMutation();
      this.options.setTextBase(text);
    } catch { this.fail(); }
  }
  insertTextAtCursor(text: string): void {
    try {
      this.options.hooks.onDraftMutation();
      this.options.insert(text);
    } catch { this.fail(); }
  }
}
