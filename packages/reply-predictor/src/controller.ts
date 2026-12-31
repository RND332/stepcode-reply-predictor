import { type BoundTurn, type CaptureContext, type FixedOutcomeCode, type ModelFetchFactory, type ResolvedAuth, type SettledEvent } from "./types.ts";
import { type CaptureCoordinator, createCaptureCoordinator } from "./capture.ts";
import { capabilityFor } from "./call.ts";
import { predict } from "./transport.ts";
import type { SettingsStore } from "./settings.ts";
import type { ControllerGeneration, DraftEpoch, EditorBridge, EditorBridgeContext, EditorHooks, InstalledEditor, OfferHost, OfferId, OfferView } from "./editor/contracts.ts";

export interface ControllerContext extends CaptureContext {
  readonly ui: EditorBridgeContext["ui"];
  readonly signal?: AbortSignal;
}
export interface ControllerPorts {
  readonly settings: Pick<SettingsStore, "snapshot" | "refresh" | "start" | "stop" | "onChange" | "readNow" | "isWatching">;
  readonly capture?: CaptureCoordinator;
  readonly editor?: EditorBridge;
  readonly sink?: { onPrediction: (text: string) => void; onOutcome: (code: FixedOutcomeCode) => void };
  readonly onOutcome?: (code: FixedOutcomeCode) => void;
  readonly resolveAuth: (model: BoundTurn["model"]) => Promise<ResolvedAuth>;
  readonly fetch: typeof globalThis.fetch;
  readonly queueFactory: ModelFetchFactory;
  readonly deadlineMs?: number;
}
export type PredictionSink = NonNullable<ControllerPorts["sink"]>;
export interface Controller {
  startSession: (ctx: ControllerContext) => Promise<void>;
  startRun: (ctx: ControllerContext) => void;
  turnStarted(): void;
  draftChanged(): void;
  retireOffer(preserveCapture?: boolean): void;
  observeRequest: (payload: unknown, ctx: ControllerContext) => void;
  messageStarted: (message: unknown) => void;
  messageEnded: (message: unknown) => void;
  usageRecorded: (entryId: string, provenance: unknown, ctx: ControllerContext) => void;
  settled: (event: SettledEvent, ctx: ControllerContext) => Promise<void>;
  invalidate: () => void;
  shutdown: () => Promise<void>;
}

interface ActiveOffer extends OfferView {
  readonly settingsRevision: number;
  readonly turn: BoundTurn;
  readonly ctx: ControllerContext;
}
interface RunningAttempt {
  readonly runId: number;
  readonly generation: ControllerGeneration;
  readonly abort: AbortController;
  preserveCaptureOnCleanup: boolean;
}

export function createController(ports: ControllerPorts): Controller {
  const capture = ports.capture ?? createCaptureCoordinator();
  let runId = 0;
  let consumedThroughRunId = 0;
  let nextOfferId = 0;
  let generation = 0 as ControllerGeneration;
  let draftEpoch = 0 as DraftEpoch;
  let running: RunningAttempt | undefined;
  let stopped = true;
  let sessionEpoch = 0;
  let unsubscribe: (() => void) | undefined;
  let sessionContext: ControllerContext | undefined;
  let installed: InstalledEditor | undefined;
  let activeOffer: ActiveOffer | undefined;

  const report = (code: FixedOutcomeCode) => {
    try { ports.onOutcome?.(code); } catch {}
    try { ports.sink?.onOutcome(code); } catch {}
  };
  const settingsEnabled = (): boolean => {
    try { return ports.settings.isWatching() ? ports.settings.snapshot().enabled : ports.settings.readNow().enabled; }
    catch { return false; }
  };
  const ownsEditor = (): boolean => {
    try { return !stopped && installed?.host.isActive() === true; } catch { return false; }
  };
  const abortRunning = (preserveCapture = false) => {
    const attempt = running;
    if (!attempt) return;
    attempt.preserveCaptureOnCleanup = preserveCapture;
    running = undefined;
    attempt.abort.abort();
  };
  const clearOfferNotification = (offerId: OfferId | undefined) => {
    if (!installed) return;
    try { installed.host.retireOffer(offerId ?? (0 as OfferId)); } catch {}
    try { installed.host.setOffer(null); } catch {}
  };
  const retireOffer = (preserveCapture = false) => {
    generation = (generation + 1) as ControllerGeneration;
    const retired = activeOffer;
    activeOffer = undefined;
    abortRunning(preserveCapture);
    clearOfferNotification(retired?.offerId);
  };
  const invalidate = () => { retireOffer(); capture.invalidate(); };
  const restoreInstalled = (ctx: ControllerContext | undefined) => {
    const current = installed;
    installed = undefined;
    if (!ctx) return;
    try { current?.restore(ctx); } catch { report("not_clean"); }
  };
  const disable = () => {
    invalidate();
    restoreInstalled(sessionContext);
  };
  const current = (turn: BoundTurn, ctx: ControllerContext, expectedGeneration: ControllerGeneration, expectedDraftEpoch: DraftEpoch): boolean => {
    if (generation !== expectedGeneration || draftEpoch !== expectedDraftEpoch || stopped || !ownsEditor() || !settingsEnabled()) return false;
    if (capture.getRunId() !== turn.runId || ctx.mode !== "tui" || !ctx.isIdle()) return false;
    if (ctx.model?.api !== turn.model.api || ctx.model.id !== turn.model.id || ctx.model.provider !== turn.model.provider || ctx.model.baseUrl !== turn.model.baseUrl || ctx.model.maxTokens !== turn.model.maxTokens || ctx.thinkingLevel !== turn.thinkingLevel) return false;
    if (ctx.ui.getEditorText() !== "") return false;
    const manager = ctx.sessionManager;
    if (manager !== turn.session.manager || manager.getSessionId() !== turn.session.sessionId || manager.getLeafId() !== turn.session.leafId) return false;
    return JSON.stringify(manager.getBranch().map((entry) => entry.id)) === JSON.stringify(turn.session.branchEntryIds);
  };
  const hooks: EditorHooks = {
    current: () => activeOffer ? Object.freeze({ offerId: activeOffer.offerId, text: activeOffer.text, generation: activeOffer.generation, draftEpoch: activeOffer.draftEpoch }) : null,
    isOfferCurrent(offerId) {
      const offer = activeOffer;
      if (!offer || offer.offerId !== offerId) return false;
      try {
        if (!installed?.host.isActive() || offer.settingsRevision !== ports.settings.snapshot().revision ||
            !current(offer.turn, offer.ctx, offer.generation, offer.draftEpoch)) {
          retireOffer();
          return false;
        }
        return true;
      } catch { retireOffer(); return false; }
    },
    claim(offerId) {
      if (!hooks.isOfferCurrent(offerId) || !activeOffer) return null;
      const text = activeOffer.text;
      draftEpoch = (draftEpoch + 1) as DraftEpoch;
      retireOffer();
      return text;
    },
    dismiss(offerId) { if (hooks.isOfferCurrent(offerId)) retireOffer(); },
    onDraftMutation: () => { draftEpoch = (draftEpoch + 1) as DraftEpoch; retireOffer(); },
    onEditorFailure: (code) => { retireOffer(); report(code); },
    reconcile() {
      if (stopped) return;
      if (!settingsEnabled()) { disable(); return; }
      if (installed && !installed.host.isActive()) retireOffer();
      if (!installed && sessionContext) install(sessionContext);
    },
  };
  const install = (ctx: ControllerContext) => {
    if (stopped || !settingsEnabled() || ctx.mode !== "tui" || !ports.editor || installed) return;
    const result = ports.editor.install(ctx, hooks);
    if (result) installed = result;
    else report("not_clean");
  };
  const controller: Controller = {
    async startSession(ctx) {
      const startEpoch = ++sessionEpoch;
      unsubscribe?.();
      unsubscribe = undefined;
      restoreInstalled(ctx);
      invalidate();
      stopped = true;
      await ports.settings.start();
      if (startEpoch !== sessionEpoch) return;
      stopped = false;
      sessionContext = ctx;
      unsubscribe = ports.settings.onChange(() => {
        if (!settingsEnabled()) disable();
        else install(ctx);
      });
      install(ctx);
      if (!settingsEnabled()) report("disabled");
    },
    startRun(ctx) {
      invalidate();
      if (stopped || !ownsEditor() || !settingsEnabled() || ctx.mode !== "tui" || ctx.model?.api !== "openai-completions") return;
      const capability = ctx.model ? capabilityFor(ctx.model) : { supported: false };
      if (!capability.supported) return;
      runId = capture.startRun(ctx);
    },
    turnStarted() { retireOffer(true); },
    draftChanged: hooks.onDraftMutation,
    retireOffer,
    observeRequest(payload, ctx) {
      if (!ownsEditor() || capture.getRunId() === null || !settingsEnabled() || ctx.mode !== "tui") return;
      capture.observeRequest(payload, ctx);
    },
    messageStarted: (message) => { if (ownsEditor()) capture.messageStarted(message); },
    messageEnded: (message) => { if (ownsEditor()) capture.messageEnded(message); },
    usageRecorded(entryId, provenance, ctx) { if (ownsEditor() && settingsEnabled() && ctx.mode === "tui") capture.usageRecorded(entryId, provenance, ctx); },
    async settled(event, ctx) {
      if (stopped || runId <= consumedThroughRunId || runId === 0) return;
      consumedThroughRunId = runId;
      const attemptGeneration = generation;
      const attemptDraftEpoch = draftEpoch;
      const attemptRunId = runId;
      let attempt: RunningAttempt | undefined;
      try {
        if (!settingsEnabled()) return report("disabled");
        if (ctx.mode !== "tui") return report("not_tui");
        if (!ownsEditor()) return report("disabled");
        if (!ctx.model || ctx.model.api !== "openai-completions") return report("unsupported_api");
        if (!capabilityFor(ctx.model).supported) return report("unsupported_cap");
        if (event.failure !== undefined || event.aborted || !ctx.isIdle()) return report("not_clean");
        if (ctx.ui.getEditorText() !== "") return report("composer_not_empty");
        const bound = capture.settle(event, ctx);
        if (bound.kind === "skip") return report(bound.code);
        const refresh = await ports.settings.refresh();
        if (!refresh.enabled || !current(bound.turn, ctx, attemptGeneration, attemptDraftEpoch)) return report(refresh.enabled ? "stale" : "disabled");
        const dispatchRevision = refresh.revision;
        const abort = new AbortController();
        attempt = { runId: attemptRunId, generation: attemptGeneration, abort, preserveCaptureOnCleanup: false };
        running = attempt;
        const result = await predict(bound.turn, {
          resolveAuth: ports.resolveAuth, fetch: ports.fetch, queueFactory: ports.queueFactory,
          signal: AbortSignal.any([abort.signal, ctx.signal ?? abort.signal]), deadlineMs: ports.deadlineMs,
        });
        if (result.kind === "skip") return report(result.code);
        const committed = await ports.settings.refresh();
        if (committed.revision !== dispatchRevision || running !== attempt || generation !== attemptGeneration || draftEpoch !== attemptDraftEpoch || !current(bound.turn, ctx, attemptGeneration, attemptDraftEpoch)) return report("stale");
        const view: OfferView = Object.freeze({ offerId: (++nextOfferId) as OfferId, text: result.text, generation, draftEpoch });
        activeOffer = { ...view, settingsRevision: committed.revision, turn: bound.turn, ctx };
        try { installed?.host.setOffer(view); } catch { retireOffer(); return report("not_clean"); }
        try { ports.sink?.onPrediction(result.text); } catch { retireOffer(); return report("not_clean"); }
      } catch { report("not_clean"); }
      finally {
        if (running === attempt) running = undefined;
        if (attempt && !attempt.preserveCaptureOnCleanup && capture.getRunId() === attempt.runId) capture.invalidate();
      }
    },
    invalidate,
    async shutdown() {
      sessionEpoch++;
      stopped = true;
      try {
        invalidate();
        unsubscribe?.();
        unsubscribe = undefined;
        restoreInstalled(sessionContext);
      } catch { report("not_clean"); }
      finally {
        installed = undefined;
        sessionContext = undefined;
        await ports.settings.stop();
      }
    },
  };
  return controller;
}
