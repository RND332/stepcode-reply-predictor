import type { EditorBridge, EditorBridgeContext, EditorHooks, InstalledEditor, OfferHost, OfferView } from "../src/editor/contracts.ts";

export interface FakeOfferHost extends OfferHost {
  offers: (OfferView | null)[];
  retired: OfferView["offerId"][];
  active: boolean;
}

export function fakeEditorBridge() {
  const hosts: FakeOfferHost[] = [];
  const installs: { ctx: EditorBridgeContext; hooks: EditorHooks; installed: InstalledEditor | undefined }[] = [];
  const bridge: EditorBridge = {
    install(ctx, hooks) {
      const offers: (OfferView | null)[] = [];
      const retired: OfferView["offerId"][] = [];
      const host: FakeOfferHost = {
        offers, retired, active: true,
        setOffer(offer) { offers.push(offer); },
        retireOffer(offerId) { retired.push(offerId); if (offers.at(-1)?.offerId === offerId) offers.push(null); },
        isOfferCurrent: hooks.isOfferCurrent, current: hooks.current, claim: hooks.claim, dismiss: hooks.dismiss,
        isActive: () => host.active,
      };
      const installed = { host, restore() { host.active = false; } };
      hosts.push(host);
      installs.push({ ctx, hooks, installed });
      return installed;
    },
  };
  return { bridge, hosts, installs };
}
