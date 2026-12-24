/**
 * 腾讯云 COS 适配层：只由服务端引用，浏览器永远拿不到密钥。
 *
 * 餐照桶必须配置私有读写。每次经业务层核验权限后，仅为相应对象签发短时下载链接。
 */
import { randomUUID } from "node:crypto";
import COS from "cos-nodejs-sdk-v5";

const PHOTO_CACHE_CONTROL = "private, no-store";
const MAX_PHOTO_URL_TTL = 900;

export type MealPhotoKeys = { objectKey: string; thumbKey: string };

export class PhotoStorageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PhotoStorageError";
  }
}

type CosBaseOptions = {
  bucket: string;
  region: string;
  prefix: string;
};

type CosOptions = CosBaseOptions & {
  secretId: string;
  secretKey: string;
};

let client: InstanceType<typeof COS> | null = null;

function env(name: string): string {
  return process.env[name]?.trim() ?? "";
}

/** 上传与签发下载链接都需要完整的服务端凭证。 */
export function isPhotoStorageConfigured(): boolean {
  return Boolean(
    env("COS_SECRET_ID") && env("COS_SECRET_KEY") && env("COS_BUCKET") && env("COS_REGION"),
  );
}

function getBaseOptions(): CosBaseOptions {
  const bucket = env("COS_BUCKET");
  const region = env("COS_REGION");
  if (!bucket || !region) {
    throw new PhotoStorageError("照片存储尚未配置");
  }
  return {
    bucket,
    region,
    prefix: normalizePrefix(env("COS_UPLOAD_PATH_PREFIX") || "bodytrace"),
  };
}

function getOptions(): CosOptions {
  const base = getBaseOptions();
  const secretId = env("COS_SECRET_ID");
  const secretKey = env("COS_SECRET_KEY");
  if (!secretId || !secretKey) {
    throw new PhotoStorageError("照片存储尚未配置");
  }
  return { ...base, secretId, secretKey };
}

function getClient(): InstanceType<typeof COS> {
  if (client) return client;
  const { secretId, secretKey } = getOptions();
  client = new COS({ SecretId: secretId, SecretKey: secretKey });
  return client;
}

/** 配置里的前缀统一去掉首尾斜杠，避免拼出 `//` 或绝对路径。 */
export function normalizePrefix(prefix: string): string {
  return prefix.trim().replace(/^\/+|\/+$/g, "");
}

/**
 * 生成一次上传的主图/缩略图 key。key 只含随机 UUID，不含用户 ID 或原始文件名，
 * 访问授权由桶权限和签名控制。
 */
export function buildMealPhotoKeys(now = new Date()): MealPhotoKeys {
  const { prefix } = getBaseOptions();
  const month = now.toISOString().slice(0, 7);
  const id = randomUUID();
  const base = [prefix, "meal-photos", month, id].filter(Boolean).join("/");
  return {
    objectKey: `${base}.webp`,
    thumbKey: `${base}_thumb.webp`,
  };
}

/** 旧配置即使仍指定公有读或自定义域名，也不能降级为永久链接。 */
export async function getMealPhotoUrl(key: string): Promise<string> {
  const { bucket, region } = getOptions();
  const ttl = Number(env("COS_PHOTO_URL_TTL"));
  const expires = Number.isInteger(ttl) && ttl > 0 ? Math.min(ttl, MAX_PHOTO_URL_TTL) : MAX_PHOTO_URL_TTL;
  try {
    const address = await new Promise<string>((resolve, reject) => {
      getClient().getObjectUrl({
        Bucket: bucket, Region: region, Key: key, Protocol: "https:", Method: "GET",
        Sign: true, Expires: expires,
        // 历史对象可能带有长期公开缓存头，下载时通过签名参数一并覆盖。
        Query: { "response-cache-control": PHOTO_CACHE_CONTROL },
      }, (error, data) => error ? reject(error) : resolve(data?.Url));
    });
    const url = new URL(address);
    if (url.protocol === "https:" && url.searchParams.get("q-signature")) return address;
  } catch {
    // SDK 异常可能包含临时链接或认证信息，不能直接透传或写入日志。
  }
  throw new PhotoStorageError("生成照片地址失败");
}

export type StoredMealPhotoObject = {
  key: string;
  lastModified: Date;
  size: number;
};

/** 列出当前前缀下的饮食照片对象，供孤儿清理脚本对比数据库。需要桶的 List 权限。 */
export async function listMealPhotoObjects(): Promise<StoredMealPhotoObject[]> {
  const { bucket, region, prefix } = getOptions();
  const cos = getClient();
  const objectPrefix = [prefix, "meal-photos"].filter(Boolean).join("/") + "/";
  const result: StoredMealPhotoObject[] = [];
  let marker: string | undefined;

  for (;;) {
    const page = await new Promise<COS.GetBucketResult>((resolve, reject) => {
      cos.getBucket(
        {
          Bucket: bucket,
          Region: region,
          Prefix: objectPrefix,
          Marker: marker,
          MaxKeys: 1000,
        },
        (error, data) => (error ? reject(new PhotoStorageError("读取照片对象列表失败")) : resolve(data)),
      );
    });
    for (const item of page.Contents ?? []) {
      result.push({
        key: item.Key,
        lastModified: new Date(item.LastModified),
        size: Number(item.Size),
      });
    }
    if (page.IsTruncated !== "true" || !page.NextMarker) break;
    marker = page.NextMarker;
  }
  return result;
}

export async function putMealPhotoObjects(
  keys: MealPhotoKeys,
  main: Buffer,
  thumb: Buffer,
): Promise<void> {
  const { bucket, region } = getOptions();
  const cos = getClient();
  const common = {
    Bucket: bucket,
    Region: region,
    ContentType: "image/webp",
    CacheControl: PHOTO_CACHE_CONTROL,
  };
  const results = await Promise.allSettled([
    cos.putObject({ ...common, Key: keys.objectKey, Body: main }),
    cos.putObject({ ...common, Key: keys.thumbKey, Body: thumb }),
  ]);
  if (results.some((result) => result.status === "rejected")) {
    // 主图成功、缩略图失败时也尽量回滚，避免留下半套对象。
    await deleteMealPhotoObjects([keys.objectKey, keys.thumbKey]).catch(() => undefined);
    throw new PhotoStorageError("照片上传失败，请稍后重试");
  }
}

/** 注销清理须逐个确认，普通照片操作仍由调用方决定失败后的处理。 */
export async function deleteMealPhotoObjects(keys: string[], requireConfirmation = false): Promise<void> {
  const unique = [...new Set(keys.filter(Boolean))];
  if (unique.length === 0) return;
  if (!requireConfirmation && !isPhotoStorageConfigured()) return;

  const { bucket, region } = getOptions();
  const cos = getClient();
  for (let i = 0; i < unique.length; i += 1000) {
    const chunk = unique.slice(i, i + 1000);
    const result = await cos.deleteMultipleObject({
      Bucket: bucket,
      Region: region,
      Objects: chunk.map((Key) => ({ Key })),
      Quiet: false,
    });
    if (result.Error?.length) {
      throw new PhotoStorageError(`有 ${result.Error.length} 个照片对象删除失败`);
    }
    if (requireConfirmation) {
      const deleted = new Set(result.Deleted?.map(item => item.Key));
      if (chunk.some(key => !deleted.has(key))) throw new PhotoStorageError("部分照片对象缺少删除回执");
    }
  }
}
