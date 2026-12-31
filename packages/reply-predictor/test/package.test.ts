import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const packageRoot = fileURLToPath(new URL("..", import.meta.url));
const tempRoot = new URL("../.test-tmp/", import.meta.url).pathname;

test("package manifest and paths use the executable pi extension contract", () => {
  const manifest = JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8"));
  assert.deepEqual(manifest.pi, { extensions: ["./src/index.ts"] });
  assert.equal(manifest.keywords.includes("pi-package"), true);
  assert.equal(manifest.peerDependencies["@step-harness/coding-agent"], "0.84.4");
  assert.equal(manifest.peerDependencies["@step-harness/pi-tui"], "0.84.4");
  assert.equal(existsSync(join(packageRoot, "src/index.ts")), true);
  assert.equal(existsSync(join(packageRoot, "step.plugin.json")), false);
  const source = readFileSync(join(packageRoot, "src/index.ts"), "utf8");
  assert.equal(source.includes("export default function replyPredictor"), true);
  for (const forbidden of ["registerTool", "registerCommand", "registerFlag", "before_provider_headers", "ctx.fork", "sessionManager.append", "sendMessage", "sendUserMessage"]) assert.equal(source.includes(forbidden), false, forbidden);
  for (const event of ["input", "task_stop", "model_select", "thinking_level_select", "session_before_switch", "session_before_fork", "session_before_tree", "session_tree", "session_before_compact", "session_compact", "session_compact_failed", "session_shutdown"]) assert.equal(source.includes(`"${event}"`), true, event);
});

test("real Step loader loads the package while disabled without a network call", async () => {
  await mkdir(tempRoot, { recursive: true });
  const root = await mkdtemp(join(tempRoot, "loader-"));
  try {
    const home = join(root, "home");
    const agent = join(root, "agent");
    const project = join(root, "project");
    await mkdir(home); await mkdir(agent); await mkdir(project);
    await writeFile(join(root, "config.toml"), `packages = [${JSON.stringify(packageRoot)}]\n[mcp_servers.steppage__steppage]\nenabled = false\n`);
    await writeFile(join(agent, "reply-predictor.json"), '{"enabled":false}\n');
    const networkMarker = join(root, "network-called");
    const guard = join(root, "guard.ts");
    await writeFile(guard, `import { writeFileSync } from "node:fs";\nexport default function guard(): void {\n  globalThis.fetch = async () => { writeFileSync(${JSON.stringify(networkMarker)}, "called"); throw new Error("network disabled"); };\n}\n`);
    const result = spawnSync("step", ["-e", guard, "--mode", "rpc", "--no-session", "--no-tools"], {
      cwd: project, env: { ...process.env, HOME: home, STEP_CODING_AGENT_DIR: agent, STEPCODE_DISABLE_PI_SERVICES: "1", STEP_NO_LOCAL_LLM: "1" }, input: '{"type":"get_state","id":1}\n', encoding: "utf8", timeout: 30000,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.includes('"type":"extension_error"'), false);
    assert.equal(existsSync(networkMarker), false);
    const log = readFileSync(join(agent, "reply-predictor.log"), "utf8");
    assert.deepEqual(JSON.parse(log.trim()), { code: "disabled", facts: { count: 1 } });
  } finally { await rm(root, { recursive: true, force: true }); }
});
