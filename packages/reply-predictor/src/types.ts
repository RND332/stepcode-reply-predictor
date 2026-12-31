export type JsonValue = null | boolean | number | string | JsonValue[] | JsonObject;
export interface JsonObject { [key: string]: JsonValue }
export type ReadonlyJsonValue = null | boolean | number | string | readonly ReadonlyJsonValue[] | { readonly [key: string]: ReadonlyJsonValue };

declare const captureBrand: unique symbol;
declare const runBrand: unique symbol;
declare const hashBrand: unique symbol;
export const bodyBrand: unique symbol = Symbol("reply-predictor.body");
export const turnBrand: unique symbol = Symbol("reply-predictor.turn");
export type CaptureId = string & { readonly [captureBrand]: "CaptureId" };
export type RunId = number & { readonly [runBrand]: "RunId" };
export type BodyHash = string & { readonly [hashBrand]: "BodyHash" };
export type BrandedBody = { readonly [bodyBrand]: true };
export type BrandedTurn = { readonly [turnBrand]: true };

export type FixedOutcomeCode =
  | "disabled" | "not_tui" | "unsupported_api" | "unsupported_cap"
  | "composer_not_empty" | "not_clean" | "no_final_assistant"
  | "cold_main_cache" | "no_payload_capture" | "ambiguous_payload_capture"
  | "unsupported_body" | "auth_unavailable" | "http_error" | "timeout"
  | "cancelled" | "malformed_response" | "tool_call_discarded"
  | "length_limit" | "output_limit" | "abstained" | "stale";
export type Skip = { readonly kind: "skip"; readonly code: FixedOutcomeCode };
export type CallResult =
  | { readonly kind: "prediction"; readonly text: string; readonly cachedTokens: number }
  | Skip;

export interface SerializedMainBody extends BrandedBody {
  readonly text: string;
  readonly hash: BodyHash;
  readonly value: Readonly<JsonObject>;
};
export interface ModelIdentity {
  readonly id: string;
  readonly api: string;
  readonly provider: string;
  readonly baseUrl: string;
  readonly maxTokens: number;
};
export interface SessionFingerprint {
  readonly manager: object;
  readonly sessionId: string;
  readonly leafId: string | null;
  readonly branchEntryIds: readonly string[];
  readonly branchEntryTypes: readonly string[];
};
export interface BoundTurn extends BrandedTurn {
  readonly runId: RunId;
  readonly generation: number;
  readonly captureId: CaptureId;
  readonly body: SerializedMainBody;
  readonly settledAssistantText: string;
  readonly cacheRead: number;
  readonly model: ModelIdentity;
  readonly thinkingLevel: string | undefined;
  readonly session: SessionFingerprint;
}
export type CaptureSettlement = { readonly kind: "ready"; readonly turn: BoundTurn } | Skip;

export interface UsageFacts {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly totalTokens: number;
};
export interface AssistantFacts {
  readonly timestamp: number;
  readonly api: string;
  readonly provider: string;
  readonly model: string;
  readonly stopReason: string;
  readonly usage: UsageFacts;
  readonly visibleText: string;
  readonly clean: boolean;
};
export interface RequestSlotBase {
  readonly id: CaptureId;
  readonly sequence: number;
  readonly session: SessionFingerprint;
  readonly thinkingLevel: string | undefined;
}
export type RequestSlot =
  | (RequestSlotBase & { readonly phase: "opened" })
  | (RequestSlotBase & { readonly phase: "awaiting_assistant"; readonly body: SerializedMainBody })
  | (RequestSlotBase & { readonly phase: "streaming"; readonly body: SerializedMainBody; readonly message: object })
  | (RequestSlotBase & { readonly phase: "awaiting_usage"; readonly body: SerializedMainBody; readonly message: object })
  | (RequestSlotBase & { readonly phase: "resolved"; readonly body: SerializedMainBody; readonly message: object; readonly entryId: string; readonly facts: AssistantFacts; readonly settledSession: SessionFingerprint })
  | (RequestSlotBase & { readonly phase: "rejected"; readonly code: FixedOutcomeCode });

export interface RequestUsageProvenance {
  readonly requestId: string;
  readonly sessionId: string;
  readonly sourceLeafId: string | null;
  readonly reasoningAtDispatch: string;
  readonly requestedProvider: string;
  readonly requestedModel: string;
  readonly api?: string;
  readonly outcome?: string;
  readonly statusCode?: number;
}

export interface CaptureContext {
  readonly mode: string;
  readonly model?: ModelIdentity;
  readonly thinkingLevel?: string;
  readonly isIdle: () => boolean;
  readonly sessionManager: {
    getSessionId(): string;
    getLeafId(): string | null;
    getBranch(): readonly { readonly id?: string; readonly type?: string }[];
    getEntry(entryId: string): unknown;
  };
};
export interface SettledEvent {
  readonly failure?: unknown;
  readonly aborted?: boolean;
};
export interface ModelFetchRequest {
  readonly model: ModelIdentity;
  readonly signal: AbortSignal;
  readonly fetch: typeof globalThis.fetch;
  readonly holdIdleWatchdog: () => () => void;
  readonly reportQueue: (queueId: string, state: { readonly state: "waiting" | "ready"; readonly position?: number } | null) => void;
  readonly registerTeardown: (task: Promise<unknown>) => void;
}
export type ModelFetchFactory = (request: ModelFetchRequest) => typeof globalThis.fetch | undefined;
export type ResolvedAuth =
  | { readonly ok: true; readonly apiKey?: string; readonly headers?: Record<string, string | null>; readonly baseUrl?: string }
  | { readonly ok: false };

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object") return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
export function isJsonValue(value: unknown): value is JsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isJsonValue);
  return isPlainObject(value) && Object.values(value).every(isJsonValue);
}
export function safePositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}
