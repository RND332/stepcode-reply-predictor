import { type ModelIdentity } from "../src/types.ts";
import type { ControllerContext } from "../src/controller.ts";

export const model: ModelIdentity = { id: "step-5", api: "openai-completions", provider: "step", baseUrl: "https://step.test/v1", maxTokens: 8192 };
export function assistant(text = "The focused tests pass.") {
  return {
    role: "assistant", content: [{ type: "text", text }], timestamp: 1234, api: "openai-completions", provider: "step", model: "step-5", stopReason: "stop",
    usage: { input: 100, output: 20, cacheRead: 7, cacheWrite: 0, totalTokens: 120, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  };
}
export function provenance(sessionId = "synthetic-session", leaf: string | null = null) {
  return { requestId: "synthetic-request", sessionId, sourceLeafId: leaf, reasoningAtDispatch: "off", requestedProvider: "step", requestedModel: "step-5", api: "openai-completions", outcome: "ok", statusCode: 200 };
}
export function fakeHost() {
  const entries = new Map<string, unknown>();
  const state = { editor: "", idle: true, leaf: null as string | null, branch: [] as { id?: string; type?: string }[], model: { ...model }, thinking: undefined as string | undefined };
  const manager = {
    getSessionId: () => "synthetic-session",
    getLeafId: () => state.leaf,
    getBranch: () => state.branch,
    getEntry: (id: string) => entries.get(id),
  };
  const ctx: ControllerContext = {
    mode: "tui", sessionManager: manager, model: state.model, thinkingLevel: state.thinking,
    isIdle: () => state.idle, ui: {
      getEditorText: () => state.editor,
      getEditorComponent: () => undefined,
      setEditorComponent: () => {},
      theme: { fg: (_color: "dim", text: string) => text },
    },
  };
  return {
    ctx, state, entries,
    persist(message: object, id = `entry-${entries.size}`) {
      entries.set(id, { type: "message", id, parentId: state.leaf, timestamp: Reflect.get(message, "timestamp"), message });
      state.leaf = id;
      state.branch.push({ id, type: "message" });
      return id;
    },
  };
}
export function persist(message: object, id = "entry-0") {
  const host = fakeHost();
  host.entries.set(id, { type: "message", id, parentId: null, timestamp: Reflect.get(message, "timestamp"), message });
  host.state.leaf = id;
  host.state.branch.push({ id, type: "message" });
  return host;
}
