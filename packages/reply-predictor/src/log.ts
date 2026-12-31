import { closeSync, chmodSync, existsSync, openSync, readSync, renameSync, statSync, writeSync } from "node:fs";
import { join } from "node:path";
import type { FixedOutcomeCode } from "./types.ts";

const CODES: ReadonlySet<string> = new Set<FixedOutcomeCode>([
  "disabled", "not_tui", "unsupported_api", "unsupported_cap", "composer_not_empty", "not_clean",
  "no_final_assistant", "cold_main_cache", "no_payload_capture", "ambiguous_payload_capture",
  "unsupported_body", "auth_unavailable", "http_error", "timeout", "cancelled", "malformed_response",
  "tool_call_discarded", "length_limit", "output_limit", "abstained", "stale",
]);
const LIMIT = 1024 * 1024;
const FACT_KEYS = new Set(["count", "status", "durationMs", "completionTokens", "cachedTokens", "transportPosts", "bytes"]);

export interface OutcomeLog {
  write(code: FixedOutcomeCode, facts?: Readonly<Record<string, number>>): void;
  close(): void;
}
export function createOutcomeLog(agentDir: string): OutcomeLog {
  const file = join(agentDir, "reply-predictor.log");
  return {
    write(code, facts = {}) {
      let fd: number | undefined;
      try {
        if (!CODES.has(code)) return;
        const numeric = Object.entries(facts).filter((entry): entry is [string, number] => FACT_KEYS.has(entry[0]) && Number.isFinite(entry[1]));
        if (!numeric.length) return;
        const line = JSON.stringify({ code, facts: Object.fromEntries(numeric) }) + "\n";
        if (existsSync(file) && statSync(file).size + Buffer.byteLength(line) > LIMIT) {
          for (let i = 3; i >= 1; i--) {
            const from = i === 1 ? file : `${file}.${i - 1}`;
            const to = `${file}.${i}`;
            if (existsSync(from)) renameSync(from, to);
          }
        }
        fd = openSync(file, "a", 0o600);
        chmodSync(file, 0o600);
        writeSync(fd, line);
      } catch {} finally { if (fd !== undefined) { try { closeSync(fd); } catch {} } }
    },
    close() {},
  };
}
export function readLogForTest(path: string): string {
  const fd = openSync(path, "r");
  try { return readFileFd(fd); } finally { closeSync(fd); }
}
function readFileFd(fd: number): string {
  const chunks: Buffer[] = [];
  const buffer = Buffer.alloc(4096);
  while (true) {
    const count = readSync(fd, buffer, 0, buffer.length, null);
    if (count === 0) break;
    chunks.push(Buffer.from(buffer.subarray(0, count)));
  }
  return Buffer.concat(chunks).toString("utf8");
}
