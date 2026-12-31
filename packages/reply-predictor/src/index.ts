import { getAgentDir, createStepModelQueueFactory } from "@step-harness/coding-agent";
import type { ExtensionAPI, ExtensionContext } from "@step-harness/coding-agent";
import { createSettingsStore } from "./settings.ts";
import { createOutcomeLog } from "./log.ts";
import { createController, type ControllerContext } from "./controller.ts";
import type { PredictionSink } from "./controller.ts";
import type { ModelFetchFactory, ModelIdentity, ResolvedAuth } from "./types.ts";
import { CURSOR_MARKER, matchesKey, visibleWidth } from "@step-harness/pi-tui";
import { createEditorBridge } from "./editor/installation.ts";
import { GhostEditor } from "./editor/ghost-editor.ts";

function sameModel(left: ModelIdentity | undefined, right: ModelIdentity | undefined): boolean {
  return Boolean(left && right && left.id === right.id && left.api === right.api && left.provider === right.provider && left.baseUrl === right.baseUrl && left.maxTokens === right.maxTokens);
}

export interface InstallOptions {
  readonly sink?: PredictionSink;
  readonly resolveAuth?: (model: ModelIdentity) => Promise<ResolvedAuth>;
  readonly fetch?: typeof globalThis.fetch;
  readonly queueFactory?: ModelFetchFactory;
}

export function installReplyPredictor(pi: ExtensionAPI, options: InstallOptions = {}): void {
  const settings = createSettingsStore(getAgentDir());
  const log = createOutcomeLog(getAgentDir());
  const queueFactory = createStepModelQueueFactory();
  const editor = createEditorBridge({
    createNative: (tui, theme, keybindings, options) => new GhostEditor(tui, theme, keybindings, options),
    measureWidth: visibleWidth, marker: CURSOR_MARKER, matchesRaw: (data, key) => matchesKey(data, key),
  });
  const controller = createController({
    settings,
    editor,
    sink: options.sink,
    resolveAuth: options.resolveAuth ?? ((model) => currentContext.model && sameModel(currentContext.model, model)
      ? currentContext.modelRegistry.getApiKeyAndHeaders(currentContext.model)
      : Promise.resolve({ ok: false })),
    fetch: options.fetch ?? globalThis.fetch,
    queueFactory: options.queueFactory ?? ((request) => currentContext.model && sameModel(currentContext.model, request.model) ? queueFactory({ ...request, model: currentContext.model }) : undefined),
    onOutcome: (code) => { log.write(code, { count: 1 }); },
  });
  let currentContext: ExtensionContext;
  const wrap = (action: (event: unknown, ctx: ControllerContext) => void | Promise<void>) =>
    (event: unknown, ctx: ExtensionContext) => {
      currentContext = ctx;
      try {
        const result = action(event, ctx);
        if (result) return result.catch(() => { log.write("not_clean", { count: 1 }); });
        return undefined;
      } catch { log.write("not_clean", { count: 1 }); }
    };
  pi.on("session_start", wrap((_event, ctx) => controller.startSession(ctx)));
  pi.on("agent_start", wrap((_event, ctx) => controller.startRun(ctx)));
  pi.on("turn_start", wrap(() => controller.turnStarted()));
  pi.on("before_provider_request", wrap((event, ctx) => {
    if (typeof event === "object" && event !== null && "payload" in event) controller.observeRequest(event.payload, ctx);
  }));
  pi.on("message_start", wrap((event, ctx) => {
    if (typeof event === "object" && event !== null && "message" in event) controller.messageStarted(event.message);
  }));
  pi.on("message_end", wrap((event, ctx) => {
    if (typeof event === "object" && event !== null && "message" in event) controller.messageEnded(event.message);
  }));
  pi.on("usage_recorded", wrap((event, ctx) => {
    if (typeof event === "object" && event !== null && "entryId" in event && typeof event.entryId === "string" && "provenance" in event) controller.usageRecorded(event.entryId, event.provenance, ctx);
  }));
  pi.on("agent_settled", wrap((event, ctx) => {
    const settled = typeof event === "object" && event !== null ? event : {};
    void controller.settled({ failure: "failure" in settled ? settled.failure : undefined, aborted: "aborted" in settled && settled.aborted === true }, ctx);
  }));
  const invalidate = wrap(() => controller.invalidate());
  pi.on("input", invalidate);
  pi.on("task_stop", invalidate);
  pi.on("model_select", invalidate);
  pi.on("thinking_level_select", invalidate);
  pi.on("session_before_switch", invalidate);
  pi.on("session_before_fork", invalidate);
  pi.on("session_before_tree", invalidate);
  pi.on("session_tree", invalidate);
  pi.on("session_before_compact", invalidate);
  pi.on("session_compact", invalidate);
  pi.on("session_compact_failed", invalidate);
  pi.on("session_shutdown", wrap(async () => { await controller.shutdown(); log.close(); }));
}

export default function replyPredictor(pi: ExtensionAPI): void {
  installReplyPredictor(pi);
}
