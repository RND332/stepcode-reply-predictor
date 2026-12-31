import test from "node:test";
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { predict } from "../src/transport.ts";
import type { ModelFetchFactory } from "../src/types.ts";
import { bind, successEnvelope } from "./harness.ts";

const pinned = process.env.STEP_CODE_SOURCE ?? "/tmp/Step-Code";

test("real Step queue factory resends identical bytes under one queue id", async () => {
  const { createStepModelQueueFactory } = await import(pathToFileURL(`${pinned}/packages/coding-agent/src/step/model-queue.ts`).href);
  const factory: ModelFetchFactory = createStepModelQueueFactory({
    queueEndpoints: { "step.test": "https://step.test/stepcode/v1/queue" },
    queueId: () => "QUEUE-PRIVATE-MARKER",
    sleep: async () => {},
  });
  const posts: { body?: string; queue?: string | null }[] = [];
  let polls = 0;
  let leaves = 0;
  const baseFetch: typeof fetch = async (input, init) => {
    const headers = new Headers(init?.headers);
    if (init?.method === "POST" && String(input).endsWith("/chat/completions")) {
      posts.push({ body: typeof init.body === "string" ? init.body : undefined, queue: headers.get("x-stepcode-queue-id") });
      if (posts.length === 1) return new Response("waiting", { status: 429, headers: { "x-stepcode-queue-state": "waiting", "retry-after-ms": "1" } });
      return new Response(JSON.stringify(successEnvelope));
    }
    if (init?.method === "GET") { polls++; return new Response(JSON.stringify({ state: "ready", retry_after_ms: 1 })); }
    if (init?.method === "POST" && String(input).endsWith("/cancel")) { leaves++; return new Response("{}"); }
    throw new Error("unexpected scripted request");
  };
  const { turn } = bind();
  const result = await predict(turn, { resolveAuth: async () => ({ ok: true, apiKey: "AUTH-PRIVATE-MARKER" }), fetch: baseFetch, signal: new AbortController().signal, queueFactory: factory });
  assert.equal(result.kind, "prediction");
  assert.equal(posts.length, 2); assert.equal(polls, 1); assert.equal(leaves, 0);
  assert.equal(posts[0]?.body, posts[1]?.body);
  assert.equal(posts[0]?.queue, "QUEUE-PRIVATE-MARKER"); assert.equal(posts[1]?.queue, posts[0]?.queue);
});

test("real queue malformed status causes one resend without application retry", async () => {
  const { createStepModelQueueFactory } = await import(pathToFileURL(`${pinned}/packages/coding-agent/src/step/model-queue.ts`).href);
  const factory: ModelFetchFactory = createStepModelQueueFactory({ queueEndpoints: { "step.test": "https://step.test/queue" }, queueId: () => "queue", sleep: async () => {}, pollFailureBudgetMs: 0 });
  let posts = 0;
  const baseFetch: typeof fetch = async (input, init) => {
    if (init?.method === "POST" && String(input).endsWith("/chat/completions")) {
      posts++;
      if (posts === 1) return new Response("waiting", { status: 429, headers: { "x-stepcode-queue-state": "waiting" } });
      return new Response(JSON.stringify(successEnvelope));
    }
    if (init?.method === "GET") return new Response("not-json");
    if (init?.method === "POST") return new Response("{}");
    throw new Error("unexpected");
  };
  const { turn } = bind();
  const result = await predict(turn, { resolveAuth: async () => ({ ok: true }), fetch: baseFetch, signal: new AbortController().signal, queueFactory: factory });
  assert.equal(result.kind, "prediction"); assert.equal(posts, 2);
});
