/**
 * Sealed mailbox adapter.
 * Ciphertext only. Haven cannot open envelopes. No plaintext logs.
 */
import {
  ackEnvelope,
  fetchEnvelope,
  publishEnvelope,
  shredEnvelope,
  shredMyEnvelopes,
} from "./api";
import { outgoingIds, rememberOutgoing } from "./graph-local";
import type { EnvelopePayload, TtlMode } from "./types";
import { readPrefs } from "./prefs";

export type OutgoingSeal = {
  recipientId: string;
  ttlMode: TtlMode;
  expiresAt: string | null;
  wrappedKey: string;
  iv: string;
  ciphertext: string;
  poster: string | null;
  groupId?: string | null;
  /** Wake the recipient's phone with a push notification (clips only). */
  notify?: boolean;
};

export async function relayPublish(seal: OutgoingSeal): Promise<{ id: string }> {
  const { groupId: _groupId, ...mailbox } = seal;
  const result = await publishEnvelope({ data: mailbox });
  try {
    await rememberOutgoing(result.id);
  } catch {
    /* vault may be locked; shred-mine still clears inbox */
  }
  return result;
}

/** Download an envelope; it stays on the server until relayAck. */
export async function relayFetch(id: string): Promise<EnvelopePayload | null> {
  return fetchEnvelope({ data: { id } });
}

/** Tell the server this phone has safely stored the envelope. */
export async function relayAck(id: string): Promise<void> {
  const retain = readPrefs().relayMode === "until-expiry";
  await ackEnvelope({ data: { id, retain } });
}

export async function relayShred(id: string): Promise<void> {
  await shredEnvelope({ data: { id } });
}

export async function relayShredMine(): Promise<{ removed: number }> {
  let ids: string[] = [];
  try {
    ids = await outgoingIds();
  } catch {
    ids = [];
  }
  return shredMyEnvelopes({ data: { ids } });
}
