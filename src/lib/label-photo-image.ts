/**
 * 配料表与 AI 识图照片的内存安全洗净模块（即用即焚 · 零落盘 · 零 COS 上传）：
 * 1. 使用 sharp 限制最大输入像素（40MP），拦截伪造格式与超大解压炸弹；
 * 2. 自动按拍摄方向旋转，等比缩放长边至 1600px（保护配料表 6pt 细小文字清晰度）；
 * 3. 重编码为纯净 JPEG（不调用 withMetadata()，100% 物理剥离 EXIF / GPS 经纬度 / 设备序列号）；
 * 4. 仅在当前请求调用栈内存中生成 Data URI 供上游视觉模型消费，绝不写磁盘或打印图片日志。
 */
import sharp from "sharp";

export const LABEL_PHOTO_MAX_BYTES = 4 * 1024 * 1024; // 单张上限 4 MiB
export const LABEL_PHOTO_MAX_EDGE = 1600;
const MAX_INPUT_PIXELS = 40_000_000;
const SUPPORTED_FORMATS = new Set(["jpeg", "png", "webp"]);

export type SanitizedVisionImage = {
  jpegBuffer: Buffer;
  dataUri: string;
  width: number;
  height: number;
  byteSize: number;
  mimeType: "image/jpeg";
};

export class LabelPhotoImageError extends Error {
  constructor(
    message: string,
    public readonly code: "invalid" | "unsupported" | "too_large",
  ) {
    super(message);
    this.name = "LabelPhotoImageError";
  }
}

/** 将原始图片字节在内存中解码、剥离全部 EXIF/GPS 元数据并重编码为 <= 1600px 的纯净 JPEG。 */
export async function sanitizeVisionPhotoBuffer(input: Buffer): Promise<SanitizedVisionImage> {
  if (!Buffer.isBuffer(input) || input.byteLength === 0) {
    throw new LabelPhotoImageError("图片内容为空，请重新拍摄或选择图片", "invalid");
  }
  if (input.byteLength > LABEL_PHOTO_MAX_BYTES) {
    throw new LabelPhotoImageError("单张图片不能超过 4 MB", "too_large");
  }

  try {
    const image = sharp(input, {
      limitInputPixels: MAX_INPUT_PIXELS,
      failOn: "error",
      animated: false,
    });
    const metadata = await image.metadata();
    const isAvif = metadata.format === "heif" && metadata.compression === "av1";
    if (!isAvif && (!metadata.format || !SUPPORTED_FORMATS.has(metadata.format))) {
      throw new LabelPhotoImageError("只支持 JPG、PNG、WebP 或 AVIF 格式的图片", "unsupported");
    }

    // 注意：绝不调用 .withMetadata()，确保彻底剥离所有 EXIF / GPS / ICC 设备隐私标签
    const out = await image
      .rotate()
      .resize({
        width: LABEL_PHOTO_MAX_EDGE,
        height: LABEL_PHOTO_MAX_EDGE,
        fit: "inside",
        withoutEnlargement: true,
      })
      .jpeg({ quality: 84, mozjpeg: true })
      .toBuffer({ resolveWithObject: true });

    return {
      jpegBuffer: out.data,
      dataUri: `data:image/jpeg;base64,${out.data.toString("base64")}`,
      width: out.info.width,
      height: out.info.height,
      byteSize: out.data.byteLength,
      mimeType: "image/jpeg",
    };
  } catch (error) {
    if (error instanceof LabelPhotoImageError) throw error;
    throw new LabelPhotoImageError("无法读取这张图片，请换一张清晰照片再试", "invalid");
  }
}

const DATA_URI_PATTERN = /^data:image\/[a-z0-9.+-]+;base64,([a-z0-9+/=\s]+)$/i;

/** 兼容 multipart File 对象、原始 Buffer 或 Base64 Data URI，统一强制经过 sharp 洗净元数据。 */
export async function sanitizeIncomingVisionInput(
  source: File | Buffer | string,
): Promise<SanitizedVisionImage> {
  if (Buffer.isBuffer(source)) {
    return sanitizeVisionPhotoBuffer(source);
  }
  if (typeof source === "string") {
    const trimmed = source.trim();
    const matched = trimmed.match(DATA_URI_PATTERN);
    const base64Payload = matched ? matched[1] : trimmed;
    let buf: Buffer;
    try {
      buf = Buffer.from(base64Payload.replace(/\s+/g, ""), "base64");
    } catch {
      throw new LabelPhotoImageError("图片编码格式无效", "invalid");
    }
    if (buf.byteLength === 0) {
      throw new LabelPhotoImageError("图片内容为空", "invalid");
    }
    return sanitizeVisionPhotoBuffer(buf);
  }
  if (source instanceof File) {
    if (source.size === 0) {
      throw new LabelPhotoImageError("图片内容为空，请重新选择", "invalid");
    }
    if (source.size > LABEL_PHOTO_MAX_BYTES) {
      throw new LabelPhotoImageError("单张图片不能超过 4 MB", "too_large");
    }
    const arrayBuf = await source.arrayBuffer();
    return sanitizeVisionPhotoBuffer(Buffer.from(arrayBuf));
  }
  throw new LabelPhotoImageError("不支持的图片输入类型", "invalid");
}
