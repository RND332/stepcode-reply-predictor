import type { EditorFactory } from "@step-harness/coding-agent";
import type { EditorComponent, KeyId } from "@step-harness/pi-tui";
import type { EditorBridge, EditorBridgeContext, EditorHooks, InstalledEditor, OfferHost, OfferView } from "./contracts.ts";
import { GhostAdapter, isPriorEditor, type GhostAdapterOptions } from "./ghost-adapter.ts";

export interface GhostSurface extends EditorComponent {
  setOffer(offer: OfferView | null): void;
  retireOffer(offerId: OfferView["offerId"]): void;
}
export type NativeGhostFactory = (...args: [...Parameters<EditorFactory>, GhostAdapterOptions]) => GhostSurface;

export interface EditorBridgeOptions {
  readonly createNative: NativeGhostFactory;
  readonly rightAcceptanceEnabled?: boolean;
  readonly measureWidth: (text: string) => number;
  readonly marker: string;
  readonly matchesRaw: (data: string, key: KeyId) => boolean;
}

interface Activation {
  readonly ctx: EditorBridgeContext;
  readonly hooks: EditorHooks;
  readonly previous: EditorFactory | undefined;
  surface?: GhostSurface;
  failed: boolean;
  inert: boolean;
}

function inertEditor(): EditorComponent {
  const value = {
    getText: () => "", setText: () => {}, handleInput: () => {}, render: () => [], invalidate: () => {},
    focused: true, actionHandlers: new Map(),
  };
  return value;
}

export function createEditorBridge(options: EditorBridgeOptions): EditorBridge {
  let activation: Activation | undefined;
  let installed: InstalledEditor | undefined;
  let inert = false;
  const factory: EditorFactory = (tui, theme, keybindings) => {
    const active = activation;
    if (!active || active.inert || inert) return inertEditor();
    try {
      const adapterOptions: GhostAdapterOptions = {
        host: installed!.host, hooks: active.hooks, isEnabled: () => !active.inert && active.ctx.ui.getEditorComponent() === factory,
        matchesAction: (data, action) => keybindings.matches(data, action), matchesRaw: options.matchesRaw,
        rightAcceptanceEnabled: options.rightAcceptanceEnabled ?? true,
        measureWidth: options.measureWidth, marker: options.marker,
        dim: (text) => active.ctx.ui.theme.fg("dim", text), requestRender: () => tui.requestRender(),
        currentWidth: () => tui.terminal.columns,
      };
      if (active.previous === undefined) {
        active.surface = options.createNative(tui, theme, keybindings, adapterOptions);
      } else {
        const inner = active.previous(tui, theme, keybindings);
        if (!isPriorEditor(inner, options.marker)) { active.failed = true; return inner; }
        active.surface = new GhostAdapter(inner, adapterOptions);
      }
      return active.surface;
    } catch (error) {
      active.failed = true;
      throw error;
    }
  };
  const install = (ctx: EditorBridgeContext, hooks: EditorHooks): InstalledEditor | undefined => {
    try {
      if (inert) return undefined;
      const current = ctx.ui.getEditorComponent();
      if (current === factory) return activation && !activation.inert && !activation.failed ? installed : undefined;
      if (activation && !activation.inert) activation.inert = true;
      const active: Activation = { ctx, hooks, previous: current, failed: false, inert: false };
      activation = active;
      const host: OfferHost = {
        setOffer: (offer) => active.surface?.setOffer(offer),
        retireOffer: (offerId) => active.surface?.retireOffer(offerId),
        isOfferCurrent: hooks.isOfferCurrent,
        current: hooks.current,
        claim: hooks.claim,
        dismiss: hooks.dismiss,
        isActive: () => {
          const current = ctx.ui.getEditorComponent();
          if (current !== factory && current !== undefined && current !== active.previous) inert = true;
          return activation === active && !active.inert && !active.failed && active.surface !== undefined && current === factory;
        },
      };
      const result: InstalledEditor = {
        host,
        restore: (restoreCtx) => {
          active.inert = true;
          active.surface?.setOffer(null);
          const current = restoreCtx.ui.getEditorComponent();
          if (current === factory) restoreCtx.ui.setEditorComponent(active.previous);
          else if (current !== undefined && current !== active.previous) inert = true;
        },
      };
      installed = result;
      ctx.ui.setEditorComponent(factory);
      if (active.failed || !active.surface || ctx.ui.getEditorComponent() !== factory) {
        result.restore(ctx);
        return undefined;
      }
      return result;
    } catch {
      if (activation) activation.inert = true;
      try {
        if (ctx.ui.getEditorComponent() === factory) ctx.ui.setEditorComponent(activation?.previous);
      } catch {}
      return undefined;
    }
  };
  return { install };
}
