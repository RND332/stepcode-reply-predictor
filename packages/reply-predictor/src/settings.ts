import { readFileSync } from "node:fs";
import { watch } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { isPlainObject } from "./types.ts";

export interface SettingsSnapshot { readonly enabled: boolean; readonly revision: number }
export interface SettingsStore {
  start(): Promise<void>;
  refresh(): Promise<SettingsSnapshot>;
  snapshot(): SettingsSnapshot;
  stop(): Promise<void>;
  onChange(callback: () => void): () => void;
  readNow(): SettingsSnapshot;
  isWatching(): boolean;
}

interface SettingsWatcher {
  on(event: "error", listener: () => void): void;
  close(): void;
}

export function parseSettings(text: string): SettingsSnapshot {
  try {
    const value: unknown = JSON.parse(text);
    if (isPlainObject(value) && Object.keys(value).length === 1 && typeof value.enabled === "boolean") return { enabled: value.enabled, revision: 0 };
    return { enabled: false, revision: 0 };
  } catch { return { enabled: false, revision: 0 }; }
}

export function createSettingsStore(
  agentDir: string,
  watchFactory: (path: string, listener: () => void) => SettingsWatcher = (path, listener) => watch(path, listener),
  readFactory: (path: string, encoding: "utf8") => Promise<string> = (path, encoding) => readFile(path, encoding),
): SettingsStore {
  const file = join(agentDir, "reply-predictor.json");
  let current: SettingsSnapshot = { enabled: false, revision: 0 };
  let watcher: SettingsWatcher | undefined;
  let epoch = 0;
  let refreshSequence = 0;
  const listeners = new Set<() => void>();
  const update = (enabled: boolean): SettingsSnapshot => {
    if (enabled !== current.enabled) {
      current = { enabled, revision: current.revision + 1 };
      for (const listener of listeners) { try { listener(); } catch {} }
    }
    return current;
  };
  const readNow = (): SettingsSnapshot => {
    refreshSequence++;
    try { return update(parseSettings(readFileSync(file, "utf8")).enabled); }
    catch { return update(false); }
  };
  const refresh = async (): Promise<SettingsSnapshot> => {
    const sequence = ++refreshSequence;
    const refreshEpoch = epoch;
    let enabled = false;
    try {
      enabled = parseSettings(await readFactory(file, "utf8")).enabled;
    } catch { enabled = false; }
    if (sequence !== refreshSequence || refreshEpoch !== epoch) return current;
    return update(enabled);
  };
  return {
    async start() {
      const startEpoch = ++epoch;
      if (!watcher) {
        try {
          let created: SettingsWatcher;
          created = watchFactory(agentDir, () => { if (watcher === created) void refresh(); });
          created.on("error", () => {
            if (watcher !== created) return;
            watcher = undefined;
            try { created.close(); } catch {}
          });
          if (startEpoch !== epoch) { created.close(); return; }
          watcher = created;
        } catch {}
      }
      await refresh();
      if (startEpoch !== epoch) return;
    },
    refresh,
    readNow,
    isWatching: () => watcher !== undefined,
    snapshot: () => current,
    async stop() { epoch++; refreshSequence++; watcher?.close(); watcher = undefined; listeners.clear(); },
    onChange(callback) { listeners.add(callback); return () => { listeners.delete(callback); }; },
  };
}
