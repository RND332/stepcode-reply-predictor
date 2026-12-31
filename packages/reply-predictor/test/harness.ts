import { readFileSync } from "node:fs";
import { createCaptureCoordinator } from "../src/capture.ts";
import type { BoundTurn } from "../src/types.ts";
import { assistant, fakeHost, provenance } from "./fake-host.ts";

export const mainBody: Record<string, unknown> = JSON.parse(readFileSync(new URL("../fixtures/eligible-main-request.json", import.meta.url), "utf8"));
export const expectedBody: Record<string, unknown> = JSON.parse(readFileSync(new URL("../fixtures/eligible-prediction-request.json", import.meta.url), "utf8"));
export const successEnvelope = { choices: [{ finish_reason: "stop", message: { role: "assistant", content: "Please add a regression test." } }], usage: { completion_tokens: 12, cached_tokens: 7 } };
export function jsonFetch(value: unknown = successEnvelope, calls: { url: string; init?: RequestInit; body?: string }[] = []): typeof fetch {
  return async (input, init) => {
    calls.push({ url: String(input), init, body: typeof init?.body === "string" ? init.body : undefined });
    return new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json" } });
  };
}
export function identityFactory(request: Parameters<import("../src/types.ts").ModelFetchFactory>[0]) { return request.fetch; }

export function bind(options: { text?: string; mutateBody?: (body: Record<string, unknown>) => void; count?: number; persistEntry?: boolean } = {}): { turn: BoundTurn; capture: ReturnType<typeof createCaptureCoordinator>; host: ReturnType<typeof fakeHost>; message: ReturnType<typeof assistant> } {
  const host = fakeHost();
  const capture = createCaptureCoordinator();
  capture.startRun(host.ctx);
  const body = structuredClone(mainBody);
  options.mutateBody?.(body);
  capture.observeRequest(body, host.ctx);
  void JSON.stringify(body);
  const message = assistant(options.text);
  capture.messageStarted(message);
  capture.messageEnded(message);
  let entryId = "entry-0";
  for (let i = 0; i < (options.count ?? 1); i++) entryId = host.persist(message, `entry-${i}`);
  if (options.persistEntry !== false) capture.usageRecorded(entryId, provenance(), host.ctx);
  const settlement = capture.settle({}, host.ctx);
  if (settlement.kind !== "ready") throw new Error(`bind failed: ${settlement.code}`);
  return { turn: settlement.turn, capture, host, message };
}
