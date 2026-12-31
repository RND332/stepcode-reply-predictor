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

test("real Step TUI wraps a preinstalled CustomEditor and submits once", async () => {
  await mkdir(tempRoot, { recursive: true });
  const root = await mkdtemp(join(tmpdir(), "rp-prior-editor-"));
  const requests: string[] = [];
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
    const body = JSON.parse(raw) as { stream?: boolean };
    requests.push(raw);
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
  const session = "reply-predictor-prior-editor";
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
    const priorMarker = join(root, "prior-editor.txt");
    const draftFile = join(root, "draft.txt");
    const extension = join(root, "prior-editor-extension.ts");
    await writeFile(extension, `import { writeFileSync } from "node:fs";
import { CustomEditor } from "@step-harness/coding-agent";
import { installReplyPredictor } from ${JSON.stringify(join(packageRoot, "src/index.ts"))};
type Event = { type?: string };
type Pi = { on(event: string, handler: (event: Event, ctx: unknown) => void): void };
export default function priorEditor(pi: Pi): void {
  pi.on("session_start", (_event, ctx) => {
    const ui = (ctx as { ui: { setEditorComponent(factory: unknown): void } }).ui;
    ui.setEditorComponent((tui: unknown, theme: unknown, keybindings: unknown) => {
      writeFileSync(${JSON.stringify(priorMarker)}, "created");
      return new CustomEditor(tui as never, theme as never, keybindings as never);
    });
  });
  installReplyPredictor(pi as never);
  pi.on("session_start", (_event, ctx) => {
    const ui = (ctx as { ui: { getEditorText(): string } }).ui;
    let previous = "";
    setInterval(() => {
      const text = ui.getEditorText();
      if (text !== previous) { previous = text; writeFileSync(${JSON.stringify(draftFile)}, text); }
    }, 20);
  });
}
`);
    const launch = join(root, "launch.sh");
    await writeFile(launch, `#!/bin/sh
cd ${JSON.stringify(project)}
export HOME=${JSON.stringify(home)}
export USERPROFILE=${JSON.stringify(home)}
export STEP_CODING_AGENT_DIR=${JSON.stringify(agent)}
export STEP_CODING_AGENT_SESSION_DIR=${JSON.stringify(sessions)}
export STEPCODE_AUTH_PATH=${JSON.stringify(join(root, "auth.json"))}
export STEPCODE_LEGACY_AUTH_PATH=${JSON.stringify(join(root, "legacy-auth.json"))}
export STEPCODE_DISABLE_PI_SERVICES=1
export STEP_NO_LOCAL_LLM=1
export AWS_EC2_METADATA_DISABLED=true
export STEP_API_KEY=fixture-key
export STEP_BASE_URL=${JSON.stringify(origin)}
export STEPCODE_DEFAULT_THEME=step-blue
export NO_COLOR=1
exec step --provider step --model step-5 --thinking off --no-tools --no-skills --no-prompt-templates --no-themes --no-context-files --no-approve --no-update-check --session ${JSON.stringify(join(root, "session.jsonl"))} --session-dir ${JSON.stringify(sessions)} --extension ${JSON.stringify(extension)} 2>${JSON.stringify(join(root, "stderr.txt"))}
`);
    await chmod(launch, 0o700);
    const started = tmux(["new-session", "-d", "-s", session, "-x", "120", "-y", "40", launch]);
    assert.equal(started.status, 0, started.stderr);
    sessionStarted = true;
    const waitFor = async (predicate: () => boolean | Promise<boolean>, timeoutMs = 7000) => {
      const startedAt = Date.now();
      while (Date.now() - startedAt < timeoutMs) {
        if (await predicate()) return;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      const stderr = existsSync(join(root, "stderr.txt")) ? await readFile(join(root, "stderr.txt"), "utf8") : "none";
      throw new Error(`timed out waiting for TUI state; pane=${tmux(["capture-pane", "-p", "-t", session]).stdout}; stderr=${stderr}`);
    };
    const paneText = () => {
      const lines = tmux(["capture-pane", "-p", "-t", session]).stdout.split("\n");
      const footer = lines.findLastIndex((line) => line.includes("Approve for Me"));
      return lines.slice(Math.max(0, footer - 4), footer + 1).join("\n");
    };
    const userMessageCount = async () => {
      const lines = (await readFile(join(root, "session.jsonl"), "utf8")).trim().split("\n").filter(Boolean);
      return lines.reduce((count, line) => {
        const entry = JSON.parse(line) as { type?: string; message?: { role?: string } };
        return count + (entry.type === "message" && entry.message?.role === "user" ? 1 : 0);
      }, 0);
    };
    await new Promise((resolve) => setTimeout(resolve, 300));
    tmux(["send-keys", "-t", session, "Enter"]);
    await waitFor(() => tmux(["capture-pane", "-p", "-t", session]).stdout.includes("step-5"));
    await waitFor(() => existsSync(priorMarker));
    tmux(["send-keys", "-t", session, "-l", "hello"]);
    tmux(["send-keys", "-t", session, "Enter"]);
    await waitFor(() => requests.length === 2);
    await waitFor(() => paneText().includes("Please add a regression test."));
    tmux(["send-keys", "-t", session, "Tab"]);
    await waitFor(async () => existsSync(draftFile) && await readFile(draftFile, "utf8") === "Please add a regression test.");
    tmux(["send-keys", "-t", session, "Enter"]);
    await waitFor(async () => await userMessageCount() === 2);
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(await userMessageCount(), 2);
    assert.equal(existsSync(priorMarker), true);
  } finally {
    if (sessionStarted) tmux(["kill-session", "-t", session]);
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
