/**
 * Group ("circle") membership sync.
 *
 * Every phone keeps its own encrypted copy of each circle. These helpers keep
 * those copies in step with sealed control packets:
 *
 * - circle-meta  — owner only: the circle's name and member list (or disband).
 * - circle-join  — a member accepted: carries their id, handle, name and key.
 * - circle-leave — a member declined or left.
 *
 * When the owner hears a join or leave it re-broadcasts circle-meta, so members
 * learn about each other's status and keys even if a direct packet was missed.
 */
import { rememberCircleName } from "./circles-local";
import {
  forgetCircle,
  isForgottenCircle,
  loadCircles,
  loadFriends,
  saveCircle,
  toCircleMembers,
} from "./graph-local";
import { getSessionKeys } from "./lock";
import type { PacketHeader, PacketMember } from "./packet";
import { sendSealedHeader } from "./signal";
import type { Circle, CircleMember, Friend } from "./types";

export type CircleSelf = {
  userId: string;
  handle: string;
  displayName: string;
};

function toPacketMembers(members: CircleMember[]): PacketMember[] {
  return members.map((m) => ({
    userId: m.userId,
    handle: m.handle,
    displayName: m.displayName,
    publicKey: m.publicKey ?? undefined,
    role: m.role,
    status: m.status,
  }));
}

function withRoles(members: CircleMember[], createdBy: string): CircleMember[] {
  return members.map((m) => ({ ...m, role: m.userId === createdBy ? "owner" : "member" }));
}

type Target = { userId: string; publicKey: string };

function targetsFor(circle: Circle, myId: string, friends: Friend[]): Target[] {
  const out: Target[] = [];
  const seen = new Set<string>([myId]);
  for (const member of circle.members) {
    if (seen.has(member.userId)) continue;
    seen.add(member.userId);
    const key = member.publicKey || friends.find((f) => f.userId === member.userId)?.publicKey;
    if (key) out.push({ userId: member.userId, publicKey: key });
  }
  return out;
}

/**
 * Sends one header to every other member. The owner goes first; when
 * `ownerRequired` is set a failure to reach the owner throws (nothing else was
 * sent yet), so the caller can keep its local state unchanged and let the
 * person retry. Everyone else is best-effort.
 */
async function sendToMembers(
  circle: Circle,
  myId: string,
  header: PacketHeader,
  ownerRequired = false,
): Promise<void> {
  const friends = await loadFriends();
  const targets = targetsFor(circle, myId, friends).sort(
    (a, b) => Number(b.userId === circle.createdBy) - Number(a.userId === circle.createdBy),
  );
  for (const target of targets) {
    try {
      await sendSealedHeader({
        recipientId: target.userId,
        recipientPublicKey: target.publicKey,
        header,
      });
    } catch (err) {
      if (ownerRequired && target.userId === circle.createdBy) {
        throw new Error("Could not reach the group. Check your connection and try again.", {
          cause: err,
        });
      }
      /* other members are best-effort; the owner re-broadcasts the list */
    }
  }
}

export function circleMetaHeader(
  circle: Circle,
  me: CircleSelf,
  opts?: { disbanded?: boolean },
): PacketHeader {
  return {
    v: 1,
    purpose: "circle-meta",
    groupId: circle.id,
    circleName: circle.name,
    createdBy: circle.createdBy,
    senderId: me.userId,
    senderHandle: me.handle,
    senderName: me.displayName,
    ...(opts?.disbanded ? { disbanded: true } : { members: toPacketMembers(circle.members) }),
  };
}

/** Owner only: tell every member the circle's current name and member list. */
export async function broadcastCircleMeta(
  circle: Circle,
  me: CircleSelf,
  opts?: { disbanded?: boolean },
): Promise<void> {
  if (circle.createdBy !== me.userId) return;
  await sendToMembers(circle, me.userId, circleMetaHeader(circle, me, opts));
}

/** Accept an invite: tell the owner and members, then mark it joined on this phone. */
export async function joinCircle(circle: Circle, me: CircleSelf): Promise<Circle> {
  const { publicKey } = getSessionKeys();
  const latest = (await loadCircles()).find((c) => c.id === circle.id) ?? circle;
  const mine: CircleMember = {
    userId: me.userId,
    handle: me.handle,
    displayName: me.displayName,
    publicKey,
    role: latest.createdBy === me.userId ? "owner" : "member",
    status: "member",
  };
  const members = latest.members.some((m) => m.userId === me.userId)
    ? latest.members.map((m) => (m.userId === me.userId ? { ...m, ...mine, role: m.role } : m))
    : [...latest.members, mine];
  const next: Circle = { ...latest, pending: false, members };
  await sendToMembers(
    next,
    me.userId,
    {
      v: 1,
      purpose: "circle-join",
      groupId: next.id,
      createdBy: next.createdBy,
      senderId: me.userId,
      senderHandle: me.handle,
      senderName: me.displayName,
      senderPublicKey: publicKey,
    },
    true,
  );
  await saveCircle(next);
  return next;
}

/**
 * Decline an invite or leave a group: tell everyone, then forget it on this
 * phone. The owner leaving disbands the group for everyone.
 */
export async function leaveCircle(circle: Circle, me: CircleSelf): Promise<void> {
  const latest = (await loadCircles()).find((c) => c.id === circle.id) ?? circle;
  if (latest.createdBy === me.userId) {
    await broadcastCircleMeta(latest, me, { disbanded: true });
  } else {
    await sendToMembers(
      latest,
      me.userId,
      {
        v: 1,
        purpose: "circle-leave",
        groupId: latest.id,
        createdBy: latest.createdBy,
        senderId: me.userId,
        senderHandle: me.handle,
        senderName: me.displayName,
      },
      true,
    );
  }
  await forgetCircle(latest.id);
}

function selfFrom(circle: Circle, myId: string): CircleSelf {
  const row = circle.members.find((m) => m.userId === myId);
  return { userId: myId, handle: row?.handle ?? "", displayName: row?.displayName ?? row?.handle ?? "" };
}

async function rebroadcastIfOwner(circle: Circle, myId: string): Promise<void> {
  if (circle.createdBy !== myId) return;
  try {
    await broadcastCircleMeta(circle, selfFrom(circle, myId));
  } catch {
    /* best-effort; the next join or leave re-broadcasts again */
  }
}

/** Incoming circle-meta. Only the circle's owner may create, edit or disband it. */
export async function applyCircleMeta(
  header: PacketHeader,
  senderId: string | undefined,
  myId: string,
): Promise<void> {
  const groupId = header.groupId;
  if (!groupId || !senderId || senderId === myId) return;
  const existing = (await loadCircles()).find((c) => c.id === groupId);

  if (existing) {
    if (existing.createdBy !== senderId) return;
    if (header.disbanded) {
      await forgetCircle(groupId);
      return;
    }
    if (header.circleName) await rememberCircleName(groupId, header.circleName);
    const name = header.circleName || existing.name;
    if (!header.members) {
      await saveCircle({ ...existing, name });
      return;
    }
    const incoming = toCircleMembers(header.members);
    if (!incoming.some((m) => m.userId === myId)) {
      // The owner's list no longer has this phone: we were removed.
      await forgetCircle(groupId);
      return;
    }
    const merged = incoming.map((m): CircleMember => {
      const prev = existing.members.find((p) => p.userId === m.userId);
      const joined =
        m.status === "member" ||
        prev?.status === "member" ||
        (m.userId === myId && !existing.pending);
      return {
        ...m,
        handle: m.handle || prev?.handle || "",
        displayName: m.displayName || prev?.displayName || "Friend",
        publicKey: m.publicKey || prev?.publicKey || null,
        status: joined ? "member" : "invited",
      };
    });
    await saveCircle({ ...existing, name, members: withRoles(merged, existing.createdBy) });
    return;
  }

  // Brand-new circle: the packet must come from the person it names as owner.
  if (!header.createdBy || header.createdBy !== senderId) return;
  if (header.disbanded) {
    await forgetCircle(groupId);
    return;
  }
  if (!header.circleName || (await isForgottenCircle(groupId))) return;
  const members = toCircleMembers(header.members ?? []);
  if (!members.some((m) => m.userId === myId)) return;
  await rememberCircleName(groupId, header.circleName);
  await saveCircle({
    id: groupId,
    name: header.circleName,
    createdBy: senderId,
    members: withRoles(members, senderId),
    pending: true,
  });
}

/** Incoming circle-join: mark that person as a member. The owner re-broadcasts. */
export async function applyCircleJoin(
  header: PacketHeader,
  senderId: string | undefined,
  myId: string,
): Promise<void> {
  const groupId = header.groupId;
  if (!groupId || !senderId || senderId === myId) return;
  const existing = (await loadCircles()).find((c) => c.id === groupId);
  if (!existing) return;
  const idx = existing.members.findIndex((m) => m.userId === senderId);
  if (idx < 0 && senderId !== existing.createdBy) return;
  const prev = idx >= 0 ? existing.members[idx] : undefined;
  const joined: CircleMember = {
    userId: senderId,
    handle: header.senderHandle || prev?.handle || "",
    displayName: header.senderName || prev?.displayName || header.senderHandle || "Friend",
    // A key we already hold (from the owner's verified friend list) wins over a
    // self-asserted one, so one member cannot swap in a key for another.
    publicKey: prev?.publicKey || header.senderPublicKey || null,
    role: senderId === existing.createdBy ? "owner" : "member",
    status: "member",
  };
  const members =
    idx >= 0
      ? existing.members.map((m, i) => (i === idx ? joined : m))
      : [...existing.members, joined];
  const next: Circle = { ...existing, members };
  await saveCircle(next);
  await rebroadcastIfOwner(next, myId);
}

/** Incoming circle-leave: drop that person. From the owner it means the group is gone. */
export async function applyCircleLeave(
  header: PacketHeader,
  senderId: string | undefined,
  myId: string,
): Promise<void> {
  const groupId = header.groupId;
  if (!groupId || !senderId || senderId === myId) return;
  const existing = (await loadCircles()).find((c) => c.id === groupId);
  if (!existing) return;
  if (senderId === existing.createdBy) {
    await forgetCircle(groupId);
    return;
  }
  if (!existing.members.some((m) => m.userId === senderId)) return;
  const next: Circle = {
    ...existing,
    members: existing.members.filter((m) => m.userId !== senderId),
  };
  await saveCircle(next);
  await rebroadcastIfOwner(next, myId);
}
