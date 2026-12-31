import { createHash } from "node:crypto";
import { capabilityFor } from "./call.ts";
import {
  type AssistantFacts, type BoundTurn, type CaptureContext, type CaptureId, type CaptureSettlement,
  type FixedOutcomeCode, type JsonValue, type ModelIdentity, type RequestSlot, type RequestUsageProvenance,
  type RunId, type SerializedMainBody, type SettledEvent, type BodyHash, bodyBrand, turnBrand, isPlainObject, isJsonValue, safePositiveInteger,
} from "./types.ts";

const skip = (code: FixedOutcomeCode): CaptureSettlement => ({ kind: "skip", code });
let captureSequence = 0;
let runSequence = 0;

function freezeJson<T extends JsonValue>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) freezeJson(child);
    Object.freeze(value);
  }
  return value;
}

function cloneGraph(value: unknown, ancestors: Set<object>, rootSentinel?: unknown): JsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value !== "object" || value === null) throw new Error("invalid");
  if (ancestors.has(value)) throw new Error("invalid");
  const array = Array.isArray(value);
  if (!array && !isPlainObject(value)) throw new Error("invalid");
  const names = Object.getOwnPropertyNames(value);
  if (Object.getOwnPropertySymbols(value).length > 0) throw new Error("invalid");
  if (names.includes("toJSON") && !(ancestors.size === 0 && Object.getOwnPropertyDescriptor(value, "toJSON")?.value === rootSentinel)) throw new Error("invalid");
  ancestors.add(value);
  try {
    if (array) {
      const length: unknown = Reflect.get(value, "length");
      if (!Number.isSafeInteger(length)) throw new Error("invalid");
      const result: JsonValue[] = [];
      for (let i = 0; i < Number(length); i++) {
        const descriptor = Object.getOwnPropertyDescriptor(value, String(i));
        if (!descriptor || !("value" in descriptor)) throw new Error("invalid");
        result.push(cloneGraph(descriptor.value, ancestors));
      }
      if (names.some((key) => key !== "length" && (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= Number(length)))) throw new Error("invalid");
      return result;
    }
    const result: Record<string, JsonValue> = Object.create(null) as Record<string, JsonValue>;
    for (const key of Object.keys(value)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor || !("value" in descriptor)) throw new Error("invalid");
      if (descriptor.value === undefined) continue;
      result[key] = cloneGraph(descriptor.value, ancestors);
    }
    for (const key of names) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor || !("value" in descriptor)) throw new Error("invalid");
      if (!Object.prototype.propertyIsEnumerable.call(value, key)) {
        const rootSentinelProperty = ancestors.size === 1 && key === "toJSON" && descriptor.value === rootSentinel;
        if (!rootSentinelProperty) cloneGraph(descriptor.value, ancestors);
      }
    }
    return result;
  } finally { ancestors.delete(value); }
}

export function installSentinel(payload: unknown, observe: (body: SerializedMainBody) => void, onDistinct?: () => void): boolean {
  try {
    if (payload === null || typeof payload !== "object" || !isPlainObject(payload) || !Object.isExtensible(payload)) return false;
    if (Object.hasOwn(payload, "toJSON")) return false;
    cloneGraph(payload, new Set());
    let expected: string | undefined;
    const sentinel = function (this: object): unknown {
      try {
        const text = JSON.stringify(cloneGraph(this, new Set(), sentinel));
        if (expected === undefined) {
          expected = text;
          const parsed: unknown = JSON.parse(text);
          if (!isJsonValue(parsed) || !isPlainObject(parsed)) throw new Error("invalid");
          const hash = createHash("sha256").update(text).digest("hex") as BodyHash;
          observe({ [bodyBrand]: true, text, hash, value: freezeJson(parsed) });
        } else if (text !== expected) {
          onDistinct?.();
          throw new Error("distinct");
        }
        return this;
      } catch { if (expected !== undefined) onDistinct?.(); return this; }
    };
    Object.defineProperty(payload, "toJSON", { value: sentinel, enumerable: false, configurable: true, writable: false });
    return true;
  } catch { return false; }
}

function bindingText(message: object): string {
  const content: unknown = Reflect.get(message, "content");
  if (!Array.isArray(content)) throw new Error("invalid");
  const texts: string[] = [];
  for (const block of content) {
    if (!isPlainObject(block)) throw new Error("invalid");
    if (block.type === "text") {
      if (typeof block.text !== "string") throw new Error("invalid");
      texts.push(block.text);
    }
  }
  return texts.join("");
}

function dispatchFacts(message: object) {
  return {
    api: stringField(Reflect.get(message, "api")),
    provider: stringField(Reflect.get(message, "provider")),
    model: stringField(Reflect.get(message, "model")),
    timestamp: numberField(Reflect.get(message, "timestamp")),
  };
}

export function readAssistantFacts(entry: unknown): AssistantFacts {
  if (!isPlainObject(entry) || entry.type !== "message" || !isPlainObject(entry.message)) throw new Error("invalid");
  const m = entry.message;
  if (m.role !== "assistant" || !isPlainObject(m.usage)) throw new Error("invalid");
  if (!Array.isArray(m.content)) throw new Error("invalid");
  const textBlocks: string[] = [];
  let hasToolCall = false;
  for (const block of m.content) {
    if (!isPlainObject(block)) throw new Error("invalid");
    if (block.type === "text") {
      if (typeof block.text !== "string") throw new Error("invalid");
      textBlocks.push(block.text);
    } else if (block.type === "toolCall" || block.type === "tool_use" || block.type === "function_call") hasToolCall = true;
  }
  const usage = m.usage;
  const fields = ["input", "output", "cacheRead", "cacheWrite", "totalTokens"] as const;
  for (const field of fields) if (typeof usage[field] !== "number" || !Number.isFinite(usage[field])) throw new Error("invalid");
  const costs = usage.cost;
  if (costs !== undefined && (!isPlainObject(costs) || ["input", "output", "cacheRead", "cacheWrite", "total"].some((key) => typeof costs[key] !== "number" || !Number.isFinite(costs[key])))) throw new Error("invalid");
  return {
    timestamp: numberField(m.timestamp), api: stringField(m.api), provider: stringField(m.provider),
    model: stringField(m.model), stopReason: stringField(m.stopReason), visibleText: textBlocks.join(""),
    clean: m.stopReason === "stop" && m.incomplete === undefined && m.errorMessage === undefined && m.errorKind === undefined && m.deferred === undefined && m.diagnostics === undefined && !hasToolCall && textBlocks.length === 1 && textBlocks[0]!.trim() !== "",
    usage: {
      input: usageField(usage.input), output: usageField(usage.output), cacheRead: usageField(usage.cacheRead),
      cacheWrite: usageField(usage.cacheWrite), totalTokens: usageField(usage.totalTokens),
    },
  };
}
function numberField(value: unknown): number { if (typeof value !== "number" || !Number.isFinite(value)) throw new Error("invalid"); return value; }
function stringField(value: unknown): string { if (typeof value !== "string" || value === "") throw new Error("invalid"); return value; }
function usageField(value: unknown): number { if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw new Error("invalid"); return value; }

function fingerprint(ctx: CaptureContext) {
  const sessionId = stringField(ctx.sessionManager.getSessionId());
  const leafId = ctx.sessionManager.getLeafId();
  if (leafId !== null) stringField(leafId);
  const branch = ctx.sessionManager.getBranch();
  if (!Array.isArray(branch)) throw new Error("invalid");
  const branchEntryIds: string[] = [];
  const branchEntryTypes: string[] = [];
  for (const entry of branch) {
    if (!isPlainObject(entry)) throw new Error("invalid");
    const id = Reflect.get(entry, "id");
    const type = Reflect.get(entry, "type");
    const customType = Reflect.get(entry, "customType");
    branchEntryIds.push(stringField(id));
    branchEntryTypes.push(type === "custom" && typeof customType === "string" ? stringField(customType) : stringField(type));
  }
  return { manager: ctx.sessionManager, sessionId, leafId, branchEntryIds, branchEntryTypes };
}

interface MutableSlot { slot: RequestSlot; serialized: boolean }

export interface CaptureCoordinator {
  startRun(ctx: CaptureContext): RunId;
  observeRequest(payload: unknown, ctx: CaptureContext): undefined;
  messageStarted(message: unknown): void;
  messageEnded(message: unknown): void;
  usageRecorded(entryId: string, provenance: unknown, ctx: CaptureContext): void;
  settle(event: SettledEvent, ctx: CaptureContext): CaptureSettlement;
  invalidate(): void;
  dispose(): void;
  getRunId(): RunId | null;
}

export function createCaptureCoordinator(): CaptureCoordinator {
  let runId: RunId | null = null;
  let generation = 0;
  let slots: MutableSlot[] = [];
  let nextAssistantSequence = 0;
  let active: { ctx: CaptureContext; session: ReturnType<typeof fingerprint>; model: ModelIdentity; thinking: string | undefined } | undefined;
  const poison = (code: FixedOutcomeCode) => {
    for (const item of slots) item.slot = { ...item.slot, phase: "rejected", code };
  };
  const reject = (item: MutableSlot, code: FixedOutcomeCode) => { item.slot = { ...item.slot, phase: "rejected", code }; };
  return {
    getRunId: () => runId,
    startRun(ctx) {
      generation++;
      runId = ++runSequence as RunId;
      slots = [];
      nextAssistantSequence = 0;
      active = { ctx, session: fingerprint(ctx), model: { ...ctx.model! }, thinking: ctx.thinkingLevel };
      return runId;
    },
    observeRequest(payload, ctx) {
      if (!active || runId === null) return undefined;
      const session = fingerprint(ctx);
      const item: MutableSlot = { slot: { phase: "opened", id: `capture-${++captureSequence}` as CaptureId, sequence: slots.length, session, thinkingLevel: active.thinking }, serialized: false };
      slots.push(item);
      if (slots.some((other) => other !== item && other.slot.phase !== "resolved")) {
        item.slot = { ...item.slot, phase: "rejected", code: "ambiguous_payload_capture" };
        poison("ambiguous_payload_capture");
        return undefined;
      }
      if (!active.model || active.model.api !== "openai-completions") { reject(item, "unsupported_api"); return undefined; }
      if (!capabilityFor(active.model).supported) { reject(item, "unsupported_cap"); return undefined; }
      const installed = installSentinel(payload, (body) => { item.serialized = true; item.slot = { ...item.slot, phase: "awaiting_assistant", body }; }, () => { poison("ambiguous_payload_capture"); });
      if (!installed) reject(item, "no_payload_capture");
      return undefined;
    },
    messageStarted(message) {
      if (!isPlainObject(message) || message.role !== "assistant") return;
      const item = slots[nextAssistantSequence];
      if (!item || item.slot.phase !== "awaiting_assistant") { poison("ambiguous_payload_capture"); return; }
      nextAssistantSequence++;
      item.slot = { ...item.slot, phase: "streaming", message };
    },
    messageEnded(message) {
      if (!isPlainObject(message) || message.role !== "assistant") return;
      const item = slots.find((candidate) => candidate.slot.phase === "streaming");
      if (!item || item.slot.phase !== "streaming") { poison("ambiguous_payload_capture"); return; }
      try {
        const started = dispatchFacts(item.slot.message);
        const ended = dispatchFacts(message);
        if (started.api !== ended.api || started.provider !== ended.provider || started.model !== ended.model || started.timestamp !== ended.timestamp) throw new Error("invalid");
      } catch { poison("ambiguous_payload_capture"); return; }
      item.slot = { ...item.slot, phase: "awaiting_usage", message };
    },
    usageRecorded(entryId, provenance, ctx) {
      const item = slots.find((candidate) => candidate.slot.phase === "awaiting_usage");
      if (!item || item.slot.phase !== "awaiting_usage") { poison("ambiguous_payload_capture"); return; }
      try {
        if (!stringField(entryId) || !isPlainObject(provenance) || !active) throw new Error("invalid");
        const p = provenance as unknown as RequestUsageProvenance;
        if (!stringField(p.requestId) || p.sessionId !== item.slot.session.sessionId || p.sourceLeafId !== item.slot.session.leafId || p.api !== active.model.api || p.requestedProvider !== active.model.provider || p.requestedModel !== active.model.id || (p.reasoningAtDispatch ?? "off") !== (active.thinking ?? "off") || p.outcome !== "ok" || (p.statusCode !== undefined && (typeof p.statusCode !== "number" || !Number.isSafeInteger(p.statusCode) || p.statusCode < 200 || p.statusCode > 299))) throw new Error("invalid");
        const entry = ctx.sessionManager.getEntry(entryId);
        const facts = readAssistantFacts(entry);
        const liveUsage = Reflect.get(item.slot.message, "usage");
        const liveText = bindingText(item.slot.message);
        if (facts.timestamp !== Reflect.get(item.slot.message, "timestamp") || facts.api !== active.model.api || facts.provider !== active.model.provider || facts.model !== active.model.id || facts.stopReason !== Reflect.get(item.slot.message, "stopReason") || facts.visibleText !== liveText || !isPlainObject(liveUsage) || JSON.stringify(facts.usage) !== JSON.stringify(Object.fromEntries(Object.keys(facts.usage).map((key) => [key, liveUsage[key]])))) throw new Error("invalid");
        item.slot = { ...item.slot, phase: "resolved", entryId, facts, settledSession: fingerprint(ctx) };
      } catch { reject(item, "not_clean"); }
    },
    settle(event, ctx) {
      if (!active || runId === null || slots.length === 0) return skip("no_payload_capture");
      if (event.failure !== undefined || event.aborted || !ctx.isIdle()) return skip("not_clean");
      if (slots.some((item) => item.slot.phase !== "resolved")) {
        const code = slots.find((item) => item.slot.phase === "rejected")?.slot;
        if (code?.phase === "rejected") return skip(code.code);
        return skip(slots.some((item) => !item.serialized) ? "no_payload_capture" : "ambiguous_payload_capture");
      }
      const final = slots.at(-1);
      if (!final || final.slot.phase !== "resolved") return skip("no_final_assistant");
      const now = fingerprint(ctx);
      if (now.manager !== final.slot.settledSession.manager || now.sessionId !== final.slot.settledSession.sessionId) return skip("not_clean");
      if (now.branchEntryIds.length < final.slot.settledSession.branchEntryIds.length) return skip("not_clean");
      for (let i = 0; i < final.slot.settledSession.branchEntryIds.length; i++) {
        if (now.branchEntryIds[i] !== final.slot.settledSession.branchEntryIds[i] || now.branchEntryTypes[i] !== final.slot.settledSession.branchEntryTypes[i]) return skip("not_clean");
      }
      for (let i = final.slot.settledSession.branchEntryIds.length; i < now.branchEntryIds.length; i++) {
        if (now.branchEntryTypes[i] !== "step.turn") return skip("not_clean");
      }
      if (!final.slot.facts.clean) return skip("not_clean");
      if (!safePositiveInteger(final.slot.facts.usage.cacheRead)) return skip("cold_main_cache");
      return { kind: "ready", turn: { [turnBrand]: true, runId, generation, captureId: final.slot.id, body: final.slot.body, settledAssistantText: final.slot.facts.visibleText, cacheRead: final.slot.facts.usage.cacheRead, model: active.model, thinkingLevel: active.thinking, session: now } };
    },
    invalidate() { active = undefined; slots = []; },
    dispose() { active = undefined; slots = []; },
  };
}
