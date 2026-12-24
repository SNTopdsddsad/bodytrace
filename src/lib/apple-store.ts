import { createHash, type X509Certificate } from "node:crypto";
import type { appleSubscription } from "@/db/schema";

/** 与 Flutter 的 Namespace.url 和 Swift 的 RFC 4122 UUID v5 保持字节级一致。 */
export function appleAccountToken(userId: string): string {
  const digest = createHash("sha1")
    .update(Buffer.from("6ba7b8119dad11d180b400c04fd430c8", "hex"))
    .update(`bodytrace:user:${userId.trim()}`, "utf8")
    .digest();
  digest[6] = (digest[6] & 0x0f) | 0x50;
  digest[8] = (digest[8] & 0x3f) | 0x80;
  const hex = digest.toString("hex", 0, 16);
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}

/** Node 的 X509Certificate 不公开自定义扩展。只读一层有界 DER，拒绝截断和不定长。 */
function children(bytes: Buffer) {
  const result: { tag: number; value: Buffer }[] = [];
  let offset = 0;
  while (offset < bytes.length) {
    const tag = bytes[offset++];
    if (offset >= bytes.length) return [];
    let size = bytes[offset++];
    if (size >= 128) {
      const count = size & 0x7f;
      if (count < 1 || count > 4 || offset + count > bytes.length) return [];
      size = bytes.readUIntBE(offset, count);
      offset += count;
    }
    if (offset + size > bytes.length) return [];
    result.push({ tag, value: bytes.subarray(offset, offset + size) });
    offset += size;
  }
  return result;
}

// 只匹配 TBSCertificate.extensions 的扩展标识，不能把证书名称或其他字段中的相同字节误认为授权。
function hasExtension(cert: X509Certificate, oid: string) {
  const [outer] = children(cert.raw);
  if (outer?.tag !== 0x30) return false;
  const [tbs] = children(outer.value);
  if (tbs?.tag !== 0x30) return false;
  const extensions = children(tbs.value).find((child) => child.tag === 0xa3);
  if (!extensions) return false;
  const [list] = children(extensions.value);
  return list?.tag === 0x30 && children(list.value).some((extension) => {
    if (extension.tag !== 0x30) return false;
    const [id] = children(extension.value);
    return id?.tag === 0x06 && id.value.toString("hex") === oid;
  });
}

export function isStoreSigningChain([leaf, issuer, root]: X509Certificate[]) {
  return root.ca && issuer.ca && !leaf.ca &&
    leaf.publicKey.asymmetricKeyType === "ec" &&
    leaf.publicKey.asymmetricKeyDetails?.namedCurve === "prime256v1" &&
    leaf.checkIssued(issuer) && issuer.checkIssued(root) && root.checkIssued(root) &&
    hasExtension(leaf, "2a864886f76364060b01") && // 1.2.840.113635.100.6.11.1
    hasExtension(issuer, "2a864886f76364060201"); // 1.2.840.113635.100.6.2.1
}

export type AppleChain = typeof appleSubscription.$inferSelect;

/** 交易回执与续期设置有独立签名时间。退款和到期是当前交易的终态，不允许同一交易恢复。 */
export function advanceAppleChain(
  previous: AppleChain | undefined,
  incoming: AppleChain,
  now: Date,
): AppleChain {
  if (!previous) return incoming;
  if (previous.transactionId !== incoming.transactionId) {
    // 交易号大小没有时间含义。退款后允许较短的新方案，但必须确实在退款后重新购买。
    if (incoming.purchaseDate <= (previous.revocationDate ?? previous.purchaseDate)) return previous;
    if ((previous.plan === "pro_lifetime") !== (incoming.plan === "pro_lifetime")) return previous;
    if (previous.status !== "revoked" && previous.currentPeriodEnd && incoming.currentPeriodEnd &&
        incoming.currentPeriodEnd <= previous.currentPeriodEnd) return previous;
    return incoming;
  }
  if (previous.status === "revoked") return previous;
  if (incoming.status === "revoked") return incoming;

  // 终态以当前账期为界。重复补单不能将过期、宽限期或取消自动续订恢复到早先的值。
  // 普通票据已到期后，苹果仍可能送达签名时间更晚的扣款宽限通知。
  if (previous.status === "expired" && incoming.status !== "grace_period") return previous;
  const newRenewal = incoming.renewalSignedDate &&
    (!previous.renewalSignedDate || incoming.renewalSignedDate > previous.renewalSignedDate);
  const newer = incoming.signedDate > previous.signedDate;
  const endGrace = incoming.status === "expired" && (!previous.currentPeriodEnd || previous.currentPeriodEnd <= now);
  const grace = incoming.status === "grace_period" && incoming.currentPeriodEnd && incoming.currentPeriodEnd > now;
  const patch = newer && (endGrace || grace) ? incoming : previous;
  return {
    ...patch,
    signedDate: newer ? incoming.signedDate : previous.signedDate,
    renewalSignedDate: newRenewal ? incoming.renewalSignedDate : previous.renewalSignedDate,
    autoRenew: patch.status === "expired" ? false : newRenewal ? incoming.autoRenew : previous.autoRenew,
  };
}

/** 一名用户可有多个原始订单。按实际购买时间处理改购，终身与周期订单独立退款。 */
export function selectAppleChain(chains: AppleChain[], now: Date, currentId?: string | null): AppleChain | undefined {
  // 先取已确认账期作为基准。先买却更晚到期的历史票据不能抢走后来已入账的短周期。
  const ordered = [...chains].sort((a, b) =>
    Number(b.originalTransactionId === currentId) - Number(a.originalTransactionId === currentId) ||
    a.purchaseDate.getTime() - b.purchaseDate.getTime());

  const latest = (lifetime: boolean) => ordered
    .filter((item) => (item.plan === "pro_lifetime") === lifetime)
    .reduce<AppleChain | undefined>((prior, item) => advanceAppleChain(prior, item, now), undefined);
  const lifetime = latest(true);
  const period = latest(false);
  if (lifetime?.status === "active") return lifetime;
  if (period && period.status !== "revoked" && period.status !== "expired" &&
      period.currentPeriodEnd && period.currentPeriodEnd > now) return period;
  if (!lifetime || !period) return lifetime ?? period;
  return lifetime.purchaseDate >= period.purchaseDate ? lifetime : period;
}

/** 两个签名入口均限制实收字节数，兼容系统回调的分块传输。 */
export async function readAppleRequest(request: Request, operation: "verify" | "webhook" = "webhook"): Promise<unknown> {
  // 客户端恢复最多携带交易、续期与应用三份 128 KiB JWS，另留 JSON 封装空间。
  const limit = (operation === "verify" ? 400 : 272) * 1024;
  const oversized = () => Response.json({ error: "商店请求体过大" }, { status: 413 });
  if (Number(request.headers.get("content-length")) > limit) return oversized();
  const reader = request.body?.getReader();
  if (!reader) return null;
  try {
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel().catch(() => {});
        return oversized();
      }
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}
