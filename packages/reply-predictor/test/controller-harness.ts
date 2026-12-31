import { createController, type ControllerContext, type ControllerPorts } from "../src/controller.ts";
import { createSettingsStore } from "../src/settings.ts";
import { fakeHost, provenance } from "./fake-host.ts";
import { identityFactory, jsonFetch, mainBody, successEnvelope } from "./harness.ts";
import { fakeEditorBridge } from "./editor-fixture.ts";

export async function controllerFixture(options: { sink?: boolean; editor?: boolean; response?: unknown; deadlineMs?: number; setting?: string; fetch?: typeof fetch; onFirstRefresh?: () => void } = {}) {
  const host = fakeHost();
  const root = new URL("../.test-tmp/", import.meta.url).pathname;
  const { mkdir, writeFile } = await import("node:fs/promises");
  await mkdir(root, { recursive: true });
  const local = createSettingsStore(root);
  await writeFile(`${root}reply-predictor.json`, options.setting ?? '{"enabled":true}', "utf8");
  let refreshes = 0;
  const settings: ControllerPorts["settings"] = {
    ...local,
    refresh: async () => {
      const snapshot = await local.refresh();
      refreshes++;
      if (refreshes === 1) options.onFirstRefresh?.();
      return snapshot;
    },
  };
  const predictions: string[] = [];
  const outcomes: string[] = [];
  const editor = fakeEditorBridge();
  const calls: { url: string; init?: RequestInit; body?: string }[] = [];
  const baseFetch = options.fetch ?? jsonFetch(options.response ?? successEnvelope, calls);
  const ports: ControllerPorts = {
    settings,
    ...(options.editor === false ? {} : { editor: editor.bridge }),
    ...(options.sink === false ? {} : { sink: { onPrediction: (text) => { predictions.push(text); }, onOutcome: (code) => { outcomes.push(code); } } }),
    resolveAuth: async () => ({ ok: true, apiKey: "PRIVATE-AUTH-MARKER" }),
    fetch: baseFetch, queueFactory: identityFactory, deadlineMs: options.deadlineMs,
  };
  const controller = createController(ports);
  await controller.startSession(host.ctx);
  const turn = async (text = "PRIVATE-PROMPT-MARKER") => {
    controller.startRun(host.ctx);
    const sourceLeafId = host.state.leaf;
    const body = structuredClone(mainBody);
    body.messages = [{ role: "user", content: text }];
    controller.observeRequest(body, host.ctx);
    void JSON.stringify(body);
    const { assistant } = await import("./fake-host.ts");
    const message = assistant("PRIVATE-REPLY-MARKER");
    controller.messageStarted(message); controller.messageEnded(message);
    const id = host.persist(message);
    controller.usageRecorded(id, provenance("synthetic-session", sourceLeafId), host.ctx);
    await controller.settled({}, host.ctx);
    return body;
  };
  return { host, controller, predictions, outcomes, calls, turn, settings, editor };
}
