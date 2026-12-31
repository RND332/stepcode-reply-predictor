import type { EditorFactory } from "@step-harness/coding-agent";
import type { FixedOutcomeCode } from "../types.ts";

declare const offerIdBrand: unique symbol;
declare const generationBrand: unique symbol;
declare const draftEpochBrand: unique symbol;

export type OfferId = number & { readonly [offerIdBrand]: "OfferId" };
export type ControllerGeneration = number & { readonly [generationBrand]: "ControllerGeneration" };
export type DraftEpoch = number & { readonly [draftEpochBrand]: "DraftEpoch" };

export interface OfferView {
  readonly offerId: OfferId;
  readonly text: string;
  readonly generation: ControllerGeneration;
  readonly draftEpoch: DraftEpoch;
}

export interface OfferAuthority {
  current(): OfferView | null;
  isOfferCurrent(offerId: OfferId): boolean;
  claim(offerId: OfferId): string | null;
  dismiss(offerId: OfferId): void;
}

export interface OfferHost extends OfferAuthority {
  setOffer(offer: OfferView | null): void;
  retireOffer(offerId: OfferId): void;
  isActive(): boolean;
}

export interface EditorHooks extends OfferAuthority {
  onDraftMutation(): void;
  onEditorFailure(code: FixedOutcomeCode): void;
  reconcile(): void;
}

export interface EditorBridgeContext {
  readonly ui: {
    getEditorText(): string;
    getEditorComponent(): EditorFactory | undefined;
    setEditorComponent(factory: EditorFactory | undefined): void;
    readonly theme: { fg(color: "dim", text: string): string };
  };
}

export interface InstalledEditor {
  readonly host: OfferHost;
  restore(ctx: EditorBridgeContext): void;
}

export interface EditorBridge {
  install(ctx: EditorBridgeContext, hooks: EditorHooks): InstalledEditor | undefined;
}
