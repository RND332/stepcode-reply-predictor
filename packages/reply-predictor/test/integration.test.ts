import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { once } from "node:events";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";

const packageRoot = fileURLToPath(new URL("..", import.meta.url));
const tempRoot = new URL("../.test-tmp/", import.meta.url).pathname;

test("real Step loader applies ordinary replacement semantics and drops the sentinel", async () => {
  await mkdir(tempRoot, { recursive: true });
  const root = await mkdtemp(join(tempRoot, "replacement-"));
  let wire = "";
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    wire = Buffer.concat(chunks).toString("utf8");
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.write(`data: ${JSON.stringify({ id: "chatcmpl-fixture", object: "chat.completion.chunk", created: 1, model: "step-5", choices: [{ index: 0, delta: { role: "assistant", content: "ok" }, finish_reason: null }] })}\n\n`);
    response.write(`data: ${JSON.stringify({ id: "chatcmpl-fixture", object: "chat.completion.chunk", created: 1, model: "step-5", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 1, total_tokens: 11 } })}\n\n`);
    response.end("data: [DONE]\n\n");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    assert(address && typeof address === "object");
    const home = join(root, "home");
    const agent = join(root, "agent");
    const project = join(root, "project");
    await mkdir(home); await mkdir(agent); await mkdir(project);
    await writeFile(join(root, "models.json"), JSON.stringify({ providers: { fixture: {
      baseUrl: `http://127.0.0.1:${address.port}/v1`, api: "openai-completions", apiKey: "fixture-key",
      models: [{ id: "step-5", name: "Fixture", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 128000, maxTokens: 4096 }],
    } } }));
    await writeFile(join(root, "config.toml"), "[mcp_servers.steppage__steppage]\nenabled = false\n");
    const observed = join(root, "observed");
    const capture = join(root, "capture.ts");
    const replacement = join(root, "replacement.ts");
    await writeFile(capture, `import { writeFileSync } from "node:fs";\nimport { installSentinel } from ${JSON.stringify(join(packageRoot, "src/capture.ts"))};\ntype Pi = { on(event: string, handler: (event: { payload: unknown }) => void): void };\nexport default function capture(pi: Pi): void {\n  pi.on("before_provider_request", (event) => { installSentinel(event.payload, () => writeFileSync(${JSON.stringify(observed)}, "observed")); });\n}\n`);
    await writeFile(replacement, `type Pi = { on(event: string, handler: (event: { payload: unknown }) => unknown): void };\nexport default function replacement(pi: Pi): void {\n  pi.on("before_provider_request", (event) => typeof event.payload === "object" && event.payload !== null ? { ...event.payload, replaced: true } : undefined);\n}\n`);
    const child = spawn("step", ["-e", capture, "-e", replacement, "--provider", "fixture", "--model", "step-5", "--thinking", "off", "--no-session", "--no-tools", "-p", "hello"], {
      cwd: project, env: { ...process.env, HOME: home, STEP_CODING_AGENT_DIR: agent, STEPCODE_DISABLE_PI_SERVICES: "1", STEP_NO_LOCAL_LLM: "1" }, stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = ""; let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += String(chunk); });
    child.stderr.on("data", (chunk) => { stderr += String(chunk); });
    const timer = setTimeout(() => { child.kill("SIGKILL"); }, 30000);
    const [code] = await once(child, "close");
    clearTimeout(timer);
    assert.equal(code, 0, stderr);
    assert.equal(stdout.includes("ok"), true);
    assert.equal(existsSync(observed), false);
    const parsed = JSON.parse(wire) as Record<string, unknown>;
    assert.equal(parsed.replaced, true);
    assert.equal(wire.includes("reply_predictor"), false);
    assert.equal(wire.includes("sentinel"), false);
  } finally {
    server.close();
    await once(server, "close");
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("real Step TUI lifecycle reaches one queue-aware prediction POST", async () => {
  await mkdir(tempRoot, { recursive: true });
  const root = await mkdtemp(join(tmpdir(), "rp-happy-"));
  const requests: { method: string; url: string; raw: string; body: Record<string, unknown> }[] = [];
  const server = createServer(async (request, response) => {
    if (request.method === "GET" && request.url?.startsWith("/v1/models")) {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(request.url === "/v1/models"
        ? { object: "list", data: [{ id: "step-5", object: "model", created: 0, owned_by: "step" }] }
        : { id: "step-5", object: "model", created: 0, owned_by: "step" }));
      return;
    }
    if (request.method !== "POST" || request.url !== "/v1/chat/completions") {
      response.writeHead(404, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: "not_found" }));
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const raw = Buffer.concat(chunks).toString("utf8");
    let body: Record<string, unknown>;
    try { body = JSON.parse(raw) as Record<string, unknown>; }
    catch {
      response.writeHead(400, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: "invalid_json" }));
      return;
    }
    requests.push({ method: request.method ?? "", url: request.url ?? "", raw, body });
    if (body.stream === true) {
      response.writeHead(200, { "content-type": "text/event-stream" });
      const chunk = (delta: Record<string, unknown>, finishReason: string | null = null) => `data: ${JSON.stringify({ id: "chatcmpl-main", object: "chat.completion.chunk", created: 1, model: "step-5", choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`;
      response.write(chunk({ role: "assistant", content: "" }));
      response.write(chunk({ content: "The focused tests pass." }));
      response.write(chunk({}, "stop"));
      response.write(`data: ${JSON.stringify({ id: "chatcmpl-main", object: "chat.completion.chunk", created: 1, model: "step-5", choices: [], usage: { prompt_tokens: 10, completion_tokens: 1, total_tokens: 11, prompt_tokens_details: { cached_tokens: 7 } } })}\n\n`);
      response.end("data: [DONE]\n\n");
      return;
    }
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({
      id: "chatcmpl-prediction",
      object: "chat.completion",
      created: 1,
      model: "step-5",
      choices: [{ index: 0, message: { role: "assistant", content: "Please add a regression test." }, finish_reason: "stop" }],
      usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12, cached_tokens: 7 },
    }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  const socket = join(root, "tmux.sock");
  const session = "reply-predictor-happy";
  const tmux = (args: string[]) => spawnSync("tmux", ["-S", socket, ...args], { encoding: "utf8" });
  let sessionStarted = false;
  try {
    const home = join(root, "home");
    const agent = join(root, "agent");
    const project = join(root, "project");
    const sessions = join(root, "sessions");
    await mkdir(home); await mkdir(agent); await mkdir(project); await mkdir(sessions);
    await writeFile(join(agent, "reply-predictor.json"), '{"enabled":true}\n');
    await writeFile(join(root, "config.toml"), "[mcp_servers.steppage__steppage]\nenabled = false\n");
    const evidence = join(root, "sentinel.json");
    const events = join(root, "events.jsonl");
    const factoryMarker = join(root, "factory.txt");
    const draftFile = join(root, "draft.txt");
    const extension = join(root, "happy-extension.ts");
    await writeFile(extension, `import { appendFileSync, writeFileSync } from "node:fs";\nimport { installReplyPredictor } from ${JSON.stringify(join(packageRoot, "src/index.ts"))};\ntype Event = { type?: string; payload?: unknown; message?: { role?: string }; entryId?: string; provenance?: { requestId?: string; outcome?: string; statusCode?: number } };\ntype Pi = { on(event: string, handler: (event: Event) => void): void };\nexport default function happy(pi: Pi): void {\n  let baseline = "";\n  let requestIndex = 0;\n  const messageIds = new WeakMap<object, number>();\n  let nextMessageId = 0;\n  const messageId = (message: object | undefined) => { if (!message) return null; const current = messageIds.get(message); if (current) return current; const id = ++nextMessageId; messageIds.set(message, id); return id; };\n  const log = (event: string, facts: Record<string, unknown> = {}) => appendFileSync(${JSON.stringify(events)}, JSON.stringify({ event, ...facts }) + "\\n");\n  for (const name of ["agent_start", "turn_start", "agent_settled", "session_start", "session_shutdown"]) pi.on(name, (event) => log(name!, { type: event.type }));
  pi.on("before_provider_request", (event) => { baseline = JSON.stringify(event.payload); log("before_provider_request", { index: ++requestIndex, toJSON: Boolean(Object.getOwnPropertyDescriptor(event.payload as object, "toJSON")) }); });\n  installReplyPredictor(pi as never);\n  let draftTimer: ReturnType<typeof setInterval> | undefined;
  pi.on("session_start", (_event, ctx) => {
    writeFileSync(${JSON.stringify(factoryMarker)}, String(Boolean(ctx.ui.getEditorComponent())));
    let previous = "";
    draftTimer = setInterval(() => {
      const text = ctx.ui.getEditorText();
      if (text !== previous) { previous = text; writeFileSync(${JSON.stringify(draftFile)}, text); }
    }, 20);
  });
  pi.on("session_shutdown", () => { if (draftTimer) clearInterval(draftTimer); });\n  pi.on("before_provider_request", (event) => {\n    const after = JSON.stringify(event.payload);\n    const descriptor = Object.getOwnPropertyDescriptor(event.payload as object, "toJSON");\n    writeFileSync(${JSON.stringify(evidence)}, JSON.stringify({ baseline, after, hasToJSON: Boolean(descriptor), enumerable: descriptor?.enumerable, configurable: descriptor?.configurable }));\n  });\n  pi.on("message_start", (event) => log("message_start", { role: event.message?.role, messageId: messageId(event.message) }));\n  pi.on("message_end", (event) => log("message_end", { role: event.message?.role, messageId: messageId(event.message) }));\n  pi.on("usage_recorded", (event) => log("usage_recorded", { entryId: event.entryId, requestId: event.provenance?.requestId, outcome: event.provenance?.outcome, statusCode: event.provenance?.statusCode }));\n}\n`);
    const launch = join(root, "launch.sh");
    await writeFile(launch, `#!/bin/sh\ncd ${JSON.stringify(project)}\nexport HOME=${JSON.stringify(home)}\nexport USERPROFILE=${JSON.stringify(home)}\nexport STEP_CODING_AGENT_DIR=${JSON.stringify(agent)}\nexport STEP_CODING_AGENT_SESSION_DIR=${JSON.stringify(sessions)}\nexport STEPCODE_AUTH_PATH=${JSON.stringify(join(root, "auth.json"))}\nexport STEPCODE_LEGACY_AUTH_PATH=${JSON.stringify(join(root, "legacy-auth.json"))}\nexport STEPCODE_DISABLE_PI_SERVICES=1\nexport STEP_NO_LOCAL_LLM=1\nexport AWS_EC2_METADATA_DISABLED=true\nexport STEP_API_KEY=fixture-key\nexport STEP_BASE_URL=${JSON.stringify(origin)}\nexport STEPCODE_DEFAULT_THEME=step-blue\nexport NO_COLOR=1\nexec step --provider step --model step-5 --thinking off --no-tools --no-skills --no-prompt-templates --no-themes --no-context-files --no-approve --no-update-check --session ${JSON.stringify(join(root, "session.jsonl"))} --session-dir ${JSON.stringify(sessions)} --extension ${JSON.stringify(extension)} 2>${JSON.stringify(join(root, "stderr.txt"))}\n`);
    await chmod(launch, 0o700);
    const started = tmux(["new-session", "-d", "-s", session, "-x", "120", "-y", "40", launch]);
    assert.equal(started.status, 0, started.stderr);
    sessionStarted = true;
    await new Promise((resolve) => setTimeout(resolve, 300));
    tmux(["send-keys", "-t", session, "Enter"]);
    let pane = "";
    for (let i = 0; i < 50; i++) {
      pane = tmux(["capture-pane", "-p", "-t", session]).stdout;
      if (pane.includes("step-5") && !pane.includes("Select your theme")) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    tmux(["send-keys", "-t", session, "-l", "hello"]);
    tmux(["send-keys", "-t", session, "Enter"]);
    for (let i = 0; i < 200 && requests.length < 2; i++) await new Promise((resolve) => setTimeout(resolve, 100));
    await new Promise((resolve) => setTimeout(resolve, 700));
    const finalPane = tmux(["capture-pane", "-p", "-t", session]).stdout;
    assert.equal(requests.length, 2, `prediction missing; factory=${existsSync(factoryMarker) ? await readFile(factoryMarker, "utf8") : "none"}; log=${existsSync(join(agent, "reply-predictor.log")) ? await readFile(join(agent, "reply-predictor.log"), "utf8") : "none"}; events=${existsSync(events) ? await readFile(events, "utf8") : "none"}; stderr=${existsSync(join(root, "stderr.txt")) ? await readFile(join(root, "stderr.txt"), "utf8") : "none"}; pane=${finalPane}`);
    const sentinel = JSON.parse(await readFile(evidence, "utf8")) as { baseline: string; after: string; hasToJSON: boolean; enumerable: boolean; configurable: boolean };
    assert.equal(sentinel.hasToJSON, true);
    assert.equal(sentinel.enumerable, false);
    assert.equal(sentinel.configurable, true);
    assert.equal(sentinel.after, sentinel.baseline);
    assert.equal(requests.length, 2);
    const [main, replay] = requests;
    assert(main && replay);
    assert.equal(main.raw, sentinel.baseline);
    assert.equal(main.body.stream, true);
    assert.equal(typeof main.body.max_completion_tokens, "number");
    assert.equal(Object.hasOwn(main.body, "max_tokens"), false);
    assert.equal(Object.hasOwn(main.body, "prompt_cache_key"), false);
    assert.equal(Object.hasOwn(main.body, "prompt_cache_retention"), false);
    assert.equal(replay.body.stream, false);
    assert.equal(Object.hasOwn(replay.body, "stream_options"), false);
    assert.equal(replay.body.store, false);
    assert.equal(typeof replay.body.max_completion_tokens, "number");
    assert(Number(replay.body.max_completion_tokens) <= 4096);
    assert.deepEqual(replay.body.model, main.body.model);
    assert.deepEqual(replay.body.tools, main.body.tools);
    assert.deepEqual(replay.body.messages, [...(main.body.messages as unknown[]), (replay.body.messages as unknown[]).at(-1)]);
    for (const [key, value] of Object.entries(main.body)) {
      if (!["messages", "stream", "stream_options", "store", "max_completion_tokens"].includes(key)) assert.deepEqual(Reflect.get(replay.body, key), value, key);
    }
    assert.equal(JSON.stringify(main.body).includes("reply_predictor"), false);
    assert.equal(JSON.stringify(replay.body).includes("reply_predictor"), false);

    const waitFor = async (predicate: () => boolean | Promise<boolean>, timeoutMs = 5000) => {
      const started = Date.now();
      while (Date.now() - started < timeoutMs) {
        if (await predicate()) return;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error("timed out waiting for TUI state");
    };
    const paneText = () => {
      const lines = tmux(["capture-pane", "-p", "-t", session]).stdout.split("\n");
      const footer = lines.findLastIndex((line) => line.includes("Approve for Me"));
      return lines.slice(Math.max(0, footer - 4), footer + 1).join("\n");
    };
    const waitForGhost = async () => {
      const started = Date.now();
      while (Date.now() - started < 5000) {
        if (paneText().includes("Please add a regression test.")) return;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error(`ghost not visible: ${paneText()}`);
    };
    const waitForDraft = (text: string) => waitFor(async () => existsSync(draftFile) && await readFile(draftFile, "utf8") === text);
    const userMessageCount = async () => {
      const lines = (await readFile(join(root, "session.jsonl"), "utf8")).trim().split("\n").filter(Boolean);
      return lines.reduce((count, line) => {
        const entry = JSON.parse(line) as { type?: string; message?: { role?: string } };
        return count + (entry.type === "message" && entry.message?.role === "user" ? 1 : 0);
      }, 0);
    };

    await waitForGhost();
    assert.equal(await userMessageCount(), 1);
    tmux(["send-keys", "-t", session, "Tab"]);
    await waitForDraft("Please add a regression test.");
    assert.equal(requests.length, 2);
    assert.equal(await userMessageCount(), 1);
    tmux(["send-keys", "-t", session, "-H", "1f"]);
    await waitForDraft("");
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(paneText().includes("Please add a regression test."), false);

    tmux(["send-keys", "-t", session, "-l", "hello again"]);
    tmux(["send-keys", "-t", session, "Enter"]);
    await waitFor(() => requests.length === 4);
    await waitForGhost();
    tmux(["send-keys", "-t", session, "Right"]);
    await waitForDraft("Please add a regression test.");
    assert.equal(requests.length, 4);
    tmux(["send-keys", "-t", session, "-H", "1f"]);
    await waitForDraft("");

    tmux(["send-keys", "-t", session, "-l", "hello again"]);
    tmux(["send-keys", "-t", session, "Enter"]);
    await waitFor(() => requests.length === 6);
    await waitForGhost();
    tmux(["send-keys", "-t", session, "Escape"]);
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(await readFile(draftFile, "utf8"), "");
    assert.equal(paneText().includes("Please add a regression test."), false);

    tmux(["send-keys", "-t", session, "-l", "hello again"]);
    tmux(["send-keys", "-t", session, "Enter"]);
    await waitFor(() => requests.length === 8);
    await waitForGhost();
    tmux(["send-keys", "-t", session, "-l", "x"]);
    tmux(["send-keys", "-t", session, "BSpace"]);
    await waitForDraft("");
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(paneText().includes("Please add a regression test."), false);

    tmux(["send-keys", "-t", session, "-l", "hello again"]);
    tmux(["send-keys", "-t", session, "Enter"]);
    await waitFor(() => requests.length === 10);
    await waitForGhost();
    tmux(["resize-window", "-t", session, "-x", "20", "-y", "40"]);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const narrowWidth = tmux(["display-message", "-p", "-t", session, "#{pane_width}"]).stdout.trim();
    assert.equal(paneText().includes("Please add a regression test."), false, `width=${narrowWidth}; pane=${paneText()}`);
    tmux(["send-keys", "-t", session, "Tab"]);
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(await readFile(draftFile, "utf8"), "");
    tmux(["resize-window", "-t", session, "-x", "120", "-y", "40"]);
    await waitForGhost();

    tmux(["send-keys", "-t", session, "Up"]);
    await waitForDraft("hello again");
    tmux(["send-keys", "-t", session, "Down"]);
    await waitForDraft("");
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(paneText().includes("Please add a regression test."), false);

    tmux(["send-keys", "-t", session, "-l", "/"]);
    await new Promise((resolve) => setTimeout(resolve, 100));
    tmux(["send-keys", "-t", session, "Tab"]);
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.notEqual(await readFile(draftFile, "utf8"), "Please add a regression test.");
    assert.equal(requests.length, 10);
  } finally {
    if (sessionStarted) tmux(["kill-session", "-t", session]);
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
