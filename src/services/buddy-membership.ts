import { and, asc, eq, or } from "drizzle-orm";
import type { db } from "@/db";
import { buddyLink, buddyMember } from "@/db/schema";

type DbTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** 首次读取只定位候选关系。锁定关系主键后再锁成员，以当前读核对双向指向，不能沿用事务快照。 */
export async function lockBuddyMembership(tx: DbTransaction, userId: string, expectedLinkId?: string) {
  const id = expectedLinkId ?? (await tx.select({ id: buddyMember.linkId }).from(buddyMember)
    .where(eq(buddyMember.userId, userId)))[0]?.id;
  if (!id) return null;
  const [link] = await tx.select().from(buddyLink).where(and(
    eq(buddyLink.id, id), eq(buddyLink.status, "active"),
    or(eq(buddyLink.userAId, userId), eq(buddyLink.userBId, userId)),
  )).for("update");
  if (!link || link.id !== id) return null;
  const members = await tx.select().from(buddyMember).where(eq(buddyMember.linkId, id))
    .orderBy(asc(buddyMember.userId)).for("update");
  const peerId = link.userAId === userId ? link.userBId : link.userAId;
  const mine = members.find((m) => m.userId === userId && m.buddyUserId === peerId);
  const peer = members.find((m) => m.userId === peerId && m.buddyUserId === userId);
  if (!mine || !peer || peerId === userId || members.length !== 2) return null;
  return { mine, peer, link };
}
