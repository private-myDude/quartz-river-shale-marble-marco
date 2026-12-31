import { kvGet, kvSet } from "./idb";
import { relayPublish, type OutgoingSeal } from "./relay";
import { readPrefs } from "./prefs";

const KEY = "haven-outbox";

export type QueuedSeal = OutgoingSeal & { queuedAt: number; localId: string };

export function onWifi(): boolean {
  if (typeof navigator === "undefined") return true;
  const conn = (navigator as Navigator & { connection?: { type?: string; saveData?: boolean } }).connection;
  if (!conn) return true;
  if (conn.type === "cellular") return false;
  if (conn.saveData) return false;
  return true;
}

export async function readOutbox(): Promise<QueuedSeal[]> {
  return (await kvGet<QueuedSeal[]>(KEY)) ?? [];
}

export async function queueSeal(seal: OutgoingSeal): Promise<void> {
  const rows = await readOutbox();
  rows.push({ ...seal, queuedAt: Date.now(), localId: crypto.randomUUID() });
  await kvSet(KEY, rows);
}

export async function replaceOutbox(rows: QueuedSeal[]): Promise<void> {
  await kvSet(KEY, rows);
}

export async function canSendNow(wifiOnly: boolean): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (typeof navigator !== "undefined" && !navigator.onLine) {
    return { ok: false, reason: "offline" };
  }
  if (wifiOnly && !onWifi()) return { ok: false, reason: "wifi" };
  return { ok: true };
}

let flushing: Promise<number> | null = null;

/** Errors the server will give every time: retrying these can never succeed. */
function isPermanent(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /too large|invalid lifetime|payload too large|413/i.test(msg);
}

/** Sends queued clips. One run at a time; each sent row is removed on its own. */
export function flushOutbox(): Promise<number> {
  if (!flushing) {
    flushing = flushOnce().finally(() => {
      flushing = null;
    });
  }
  return flushing;
}

async function flushOnce(): Promise<number> {
  const ready = await canSendNow(readPrefs().wifiOnly);
  if (!ready.ok) return 0;
  const rows = await readOutbox();
  if (!rows.length) return 0;
  let sent = 0;
  for (const row of rows) {
    let done = false;
    try {
      const { queuedAt: _q, localId: _id, ...seal } = row;
      await relayPublish(seal);
      sent += 1;
      done = true;
    } catch (err) {
      done = isPermanent(err);
    }
    if (done) {
      // Re-read so clips queued while this run was sending are kept.
      const current = await readOutbox();
      await replaceOutbox(current.filter((r) => r.localId !== row.localId));
    }
  }
  return sent;
}
