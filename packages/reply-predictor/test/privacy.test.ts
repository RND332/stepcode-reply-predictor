import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createController } from "../src/controller.ts";
import { createSettingsStore } from "../src/settings.ts";
import { createOutcomeLog, readLogForTest } from "../src/log.ts";
import { assistant, fakeHost, provenance } from "./fake-host.ts";
import { mainBody, successEnvelope } from "./harness.ts";
import type { ModelFetchFactory } from "../src/types.ts";
import { fakeEditorBridge } from "./editor-fixture.ts";

const pinned = process.env.STEP_CODE_SOURCE ?? "/tmp/Step-Code";
const tempRoot = new URL("../.test-tmp/", import.meta.url).pathname;

test("privacy marker scan covers prompts, tools, headers, auth, session, queue, outcomes, and logs", async () => {
  await mkdir(tempRoot, { recursive: true });
  const dir = await mkdtemp(join(tempRoot, "privacy-"));
  const markers = {
    prompt: "PRIVATE-PROMPT-MARKER-7f31",
    tool: "PRIVATE-TOOL-MARKER-7f31",
    header: "PRIVATE-HEADER-MARKER-7f31",
    auth: "PRIVATE-AUTH-MARKER-7f31",
    session: "PRIVATE-SESSION-MARKER-7f31",
    queue: "PRIVATE-QUEUE-MARKER-7f31",
    reply: "PRIVATE-REPLY-MARKER-7f31",
    prediction: "PRIVATE-PREDICTION-MARKER-7f31",
  };
  const originalConsole = { log: console.log, error: console.error, warn: console.warn };
  const consoleLines: string[] = [];
  console.log = (...args: unknown[]) => { consoleLines.push(args.map(String).join(" ")); };
  console.error = (...args: unknown[]) => { consoleLines.push(args.map(String).join(" ")); };
  console.warn = (...args: unknown[]) => { consoleLines.push(args.map(String).join(" ")); };
  try {
    await writeFile(join(dir, "reply-predictor.json"), '{"enabled":true}\n');
    const host = fakeHost();
    host.ctx.sessionManager.getSessionId = () => markers.session;
    const settings = createSettingsStore(dir);
    const log = createOutcomeLog(dir);
    const predictions: string[] = [];
    const outcomes: string[] = [];
    const { createStepModelQueueFactory } = await import(pathToFileURL(`${pinned}/packages/coding-agent/src/step/model-queue.ts`).href);
    const queueFactory: ModelFetchFactory = createStepModelQueueFactory({ queueEndpoints: { "step.test": "https://step.test/queue" }, queueId: () => markers.queue });
    const requests: { headers: Headers; body: string }[] = [];
    const baseFetch: typeof fetch = async (_input, init) => {
      const raw = init?.body;
      const body = typeof raw === "string" ? raw : raw instanceof Uint8Array ? new TextDecoder().decode(raw) : "";
      requests.push({ headers: new Headers(init?.headers), body });
      return new Response(JSON.stringify({ ...successEnvelope, choices: [{ finish_reason: "stop", message: { role: "assistant", content: markers.prediction } }] }));
    };
    const controller = createController({
      settings,
      editor: fakeEditorBridge().bridge,
      sink: { onPrediction: (text) => { predictions.push(text); }, onOutcome: (code) => { outcomes.push(code); } },
      onOutcome: (code) => { log.write(code, { count: 1 }); },
      resolveAuth: async () => ({ ok: true, apiKey: markers.auth, headers: { "x-private": markers.header } }),
      fetch: baseFetch,
      queueFactory,
    });
    await controller.startSession(host.ctx);
    const runTurn = async (cacheRead: number) => {
      controller.startRun(host.ctx);
      const body = structuredClone(mainBody);
      body.messages = [{ role: "user", content: markers.prompt }];
      const tools = body.tools;
      if (Array.isArray(tools) && tools[0] && typeof tools[0] === "object" && "function" in tools[0]) {
        const fn = tools[0].function;
        if (fn && typeof fn === "object") fn.description = markers.tool;
      }
      controller.observeRequest(body, host.ctx);
      void JSON.stringify(body);
      const message = assistant(markers.reply);
      message.usage.cacheRead = cacheRead;
      controller.messageStarted(message); controller.messageEnded(message);
      const sourceLeaf = host.state.leaf;
      const id = host.persist(message);
      controller.usageRecorded(id, provenance(markers.session, sourceLeaf), host.ctx);
      await controller.settled({}, host.ctx);
    };
    await runTurn(7);
    await runTurn(0);
    await controller.shutdown();
    assert.deepEqual(predictions, [markers.prediction]);
    assert.deepEqual(outcomes, ["cold_main_cache"]);
    assert.equal(requests.length, 1);
    assert.equal(requests[0]?.headers.get("authorization"), `Bearer ${markers.auth}`);
    assert.equal(requests[0]?.headers.get("x-private"), markers.header);
    assert.equal(requests[0]?.headers.get("x-stepcode-queue-id"), markers.queue);
    assert.equal(requests[0]?.body.includes(markers.prompt), true);
    assert.equal(requests[0]?.body.includes(markers.tool), true);
    assert.equal(requests[0]?.body.includes(markers.reply), true);
    const scanned = [readLogForTest(join(dir, "reply-predictor.log")), JSON.stringify(outcomes), consoleLines.join("\n")].join("\n");
    for (const marker of Object.values(markers)) assert.equal(scanned.includes(marker), false);
    for (const path of ["index.ts", "controller.ts", "capture.ts", "call.ts", "transport.ts", "settings.ts", "log.ts"]) {
      const source = await readFile(new URL(`../src/${path}`, import.meta.url), "utf8");
      assert.equal(/console\.|process\.(stdout|stderr)/.test(source), false, path);
    }
  } finally {
    console.log = originalConsole.log; console.error = originalConsole.error; console.warn = originalConsole.warn;
    await rm(dir, { recursive: true, force: true });
  }
});
