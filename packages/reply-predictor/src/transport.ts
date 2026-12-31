import { type BoundTurn, type CallResult, type ModelFetchFactory, type ResolvedAuth, isPlainObject } from "./types.ts";
import { parseResponse, prepareBody } from "./call.ts";

const BODY_CAP = 256 * 1024;
export interface CallPorts {
  readonly resolveAuth: (model: BoundTurn["model"]) => Promise<ResolvedAuth>;
  readonly fetch: typeof globalThis.fetch;
  readonly signal: AbortSignal;
  readonly queueFactory: ModelFetchFactory;
  readonly deadlineMs?: number;
}

export function endpointFor(baseUrl: string): string | undefined {
  try {
    if (typeof baseUrl !== "string" || /[\u0000-\u0020]/.test(baseUrl)) return undefined;
    const url = new URL(baseUrl);
    if (url.username || url.password || url.search || url.hash || baseUrl.includes("?") || baseUrl.includes("#")) return undefined;
    if (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]", "::1"].includes(url.hostname))) return undefined;
    return `${url.href.replace(/\/+$/, "")}/chat/completions`;
  } catch { return undefined; }
}
function validHeader(name: string, value: string): boolean {
  return /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) && !/[\u0000-\u001f\u007f]/.test(value);
}
function authHeaders(auth: ResolvedAuth): Record<string, string> | undefined {
  if (!isPlainObject(auth) || auth.ok !== true) return undefined;
  if (auth.apiKey !== undefined && (typeof auth.apiKey !== "string" || auth.apiKey === "" || /[\u0000-\u001f\u007f]/.test(auth.apiKey))) return undefined;
  if (auth.headers !== undefined && !isPlainObject(auth.headers)) return undefined;
  const result: Record<string, string> = {};
  for (const [name, value] of Object.entries(auth.headers ?? {})) {
    if (value === null) continue;
    if (typeof value !== "string" || !validHeader(name, value)) return undefined;
    result[name.toLowerCase()] = value;
  }
  if (auth.apiKey !== undefined && !Object.keys(result).some((name) => name === "authorization")) result.authorization = `Bearer ${auth.apiKey}`;
  result["content-type"] = "application/json";
  return result;
}

export async function readBodyBounded(response: Response, signal: AbortSignal): Promise<Uint8Array | { readonly kind: "skip"; readonly code: "http_error" | "timeout" | "cancelled" }> {
  const abortCode = () => ({ kind: "skip" as const, code: signal.aborted ? "timeout" as const : "http_error" as const });
  if (signal.aborted) return abortCode();
  if (!response.body) return { kind: "skip", code: "http_error" };
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let aborted = false;
  let rejectAbort: ((reason: unknown) => void) | undefined;
  const abortedPromise = new Promise<never>((_resolve, reject) => {
    rejectAbort = reject;
    if (signal.aborted) reject(signal.reason);
  });
  const onAbort = () => { aborted = true; rejectAbort?.(signal.reason); void reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    if (signal.aborted) onAbort();
    while (true) {
      const { done, value } = await Promise.race([reader.read(), abortedPromise]);
      if (aborted) return abortCode();
      if (done) break;
      size += value.byteLength;
      if (size > BODY_CAP) { void reader.cancel().catch(() => {}); return { kind: "skip", code: "http_error" }; }
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return bytes;
  } catch { return abortCode(); }
  finally { signal.removeEventListener("abort", onAbort); reader.releaseLock(); }
}

export async function predict(turn: BoundTurn, ports: CallPorts): Promise<CallResult> {
  const prepared = prepareBody(turn);
  if ("kind" in prepared) return prepared;
  const controller = new AbortController();
  const teardowns: Promise<unknown>[] = [];
  let timedOut = false;
  const timeout = setTimeout(() => { timedOut = true; controller.abort(); }, ports.deadlineMs ?? 15000);
  const onExternalAbort = () => { controller.abort(); };
  ports.signal.addEventListener("abort", onExternalAbort, { once: true });
  if (ports.signal.aborted) controller.abort();
  const failure = (): CallResult => controller.signal.aborted
    ? { kind: "skip", code: timedOut ? "timeout" : "cancelled" }
    : { kind: "skip", code: "http_error" };
  try {
    const abortPromise = new Promise<never>((_resolve, reject) => {
      if (controller.signal.aborted) reject(controller.signal.reason);
      else controller.signal.addEventListener("abort", () => { reject(controller.signal.reason); }, { once: true });
    });
    let auth: ResolvedAuth;
    try { auth = await Promise.race([Promise.resolve().then(() => ports.resolveAuth(turn.model)), abortPromise]); }
    catch { return failure(); }
    if (!isPlainObject(auth) || auth.ok !== true) return { kind: "skip", code: "auth_unavailable" };
    if (auth.baseUrl !== undefined && (typeof auth.baseUrl !== "string" || auth.baseUrl === "")) return { kind: "skip", code: "auth_unavailable" };
    const endpoint = endpointFor(auth.baseUrl ?? turn.model.baseUrl);
    const headers = authHeaders(auth);
    if (!endpoint || !headers) return { kind: "skip", code: "auth_unavailable" };
    if (controller.signal.aborted) return failure();
    const queued = ports.queueFactory({
      model: turn.model, signal: controller.signal, fetch: ports.fetch,
      holdIdleWatchdog: () => () => {}, reportQueue: () => {}, registerTeardown: (task) => { teardowns.push(task); },
    });
    if (!queued) return { kind: "skip", code: "http_error" };
    let response: Response;
    try { response = await Promise.race([queued(endpoint, { method: "POST", headers, body: prepared.bytes, redirect: "error", cache: "no-store", signal: controller.signal }), abortPromise]); }
    catch { return failure(); }
    if (response.status !== 200 || response.redirected) { void response.body?.cancel().catch(() => {}); return failure(); }
    const bytes = await readBodyBounded(response, controller.signal);
    if ("kind" in bytes) return failure();
    try {
      const raw: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
      return parseResponse(raw);
    } catch { return { kind: "skip", code: "malformed_response" }; }
  } catch { return failure(); }
  finally {
    clearTimeout(timeout);
    ports.signal.removeEventListener("abort", onExternalAbort);
    void Promise.allSettled(teardowns);
  }
}
