import { ATTACHMENT_LIMITS, isAllowedMimeType } from '@cedar/domain/constants';

export type ImageCompressionErrorCode =
  | 'UNSUPPORTED_MIME'
  | 'DECODE_FAILED'
  | 'ENCODE_FAILED'
  | 'SIZE_EXCEEDED';

export class ImageCompressionError extends Error {
  readonly code: ImageCompressionErrorCode;

  constructor(code: ImageCompressionErrorCode, message: string) {
    super(message);
    this.name = 'ImageCompressionError';
    this.code = code;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export interface DecodedImageSource {
  readonly width: number;
  readonly height: number;
  readonly source?: CanvasImageSource;
  readonly close?: () => void;
}

export interface ImageCanvasEncoderInput {
  readonly image: DecodedImageSource;
  readonly targetWidth: number;
  readonly targetHeight: number;
  readonly mimeType: 'image/webp' | 'image/jpeg';
  readonly quality: number;
}

export interface CompressImageOptions {
  readonly maxDimensionPx?: number;
  readonly maxBytes?: number;
  readonly quality?: number;
  readonly preferredMimeType?: 'image/webp' | 'image/jpeg';
  readonly decodeImage?: (file: File) => Promise<DecodedImageSource>;
  readonly encodeImage?: (input: ImageCanvasEncoderInput) => Promise<Blob | null>;
}

export interface CompressedImageResult {
  readonly blob: Blob;
  readonly mimeType: string;
  readonly fileName: string;
  readonly width: number;
  readonly height: number;
  readonly sizeBytes: number;
}

const DEFAULT_IMAGE_QUALITY = 0.82;
const QUALITY_FALLBACK_STEPS = [0.7, 0.56] as const;

export function computeClampedDimensions(
  width: number,
  height: number,
  maxDimensionPx: number = ATTACHMENT_LIMITS.MAX_IMAGE_DIMENSION_PX,
): { width: number; height: number } {
  const safeMax = Math.max(1, Math.floor(maxDimensionPx));
  const safeWidth = Number.isFinite(width) && width > 0 ? width : 1;
  const safeHeight = Number.isFinite(height) && height > 0 ? height : 1;

  const longest = Math.max(safeWidth, safeHeight);
  if (longest <= safeMax) {
    return {
      width: Math.max(1, Math.round(safeWidth)),
      height: Math.max(1, Math.round(safeHeight)),
    };
  }

  const ratio = safeMax / longest;
  return {
    width: Math.min(safeMax, Math.max(1, Math.round(safeWidth * ratio))),
    height: Math.min(safeMax, Math.max(1, Math.round(safeHeight * ratio))),
  };
}

function extensionForMime(mimeType: string): string {
  switch (mimeType.toLowerCase()) {
    case 'image/webp':
      return '.webp';
    case 'image/jpeg':
      return '.jpg';
    case 'image/png':
      return '.png';
    default:
      return '.webp';
  }
}

export function normalizeCompressedFileName(originalName: string, mimeType: string): string {
  const trimmed = originalName.trim();
  const baseName = trimmed.length > 0 ? trimmed.replace(/\.[^/.]+$/, '') : 'imagen';
  const safeBase = baseName.length > 0 ? baseName : 'imagen';
  return `${safeBase}${extensionForMime(mimeType)}`;
}

async function decodeWithImageElement(file: File): Promise<DecodedImageSource> {
  if (typeof Image === 'undefined' || typeof URL?.createObjectURL !== 'function') {
    throw new ImageCompressionError(
      'DECODE_FAILED',
      'Image decoding is unavailable in this environment',
    );
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image();
      element.decoding = 'async';
      element.onload = () => resolve(element);
      element.onerror = () =>
        reject(new ImageCompressionError('DECODE_FAILED', 'Unable to decode image file'));
      element.src = objectUrl;
    });

    const width = img.naturalWidth || img.width;
    const height = img.naturalHeight || img.height;
    if (width <= 0 || height <= 0) {
      throw new ImageCompressionError('DECODE_FAILED', 'Decoded image has invalid dimensions');
    }

    return {
      width,
      height,
      source: img,
    };
  } finally {
    if (typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(objectUrl);
    }
  }
}

async function defaultDecodeImage(file: File): Promise<DecodedImageSource> {
  if (typeof globalThis.createImageBitmap === 'function') {
    try {
      const bitmap = await globalThis.createImageBitmap(file);
      return {
        width: bitmap.width,
        height: bitmap.height,
        source: bitmap,
        close: () => {
          bitmap.close();
        },
      };
    } catch {
      // Fall back to HTMLImageElement decoding when createImageBitmap rejects.
    }
  }

  return decodeWithImageElement(file);
}

async function defaultEncodeImage(input: ImageCanvasEncoderInput): Promise<Blob | null> {
  const { image, targetWidth, targetHeight, mimeType, quality } = input;
  if (!image.source) {
    throw new ImageCompressionError('ENCODE_FAILED', 'Missing canvas image source');
  }

  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    const canvas = document.createElement('canvas');
    canvas.width = targetWidth;
    canvas.height = targetHeight;
    const context = canvas.getContext('2d');
    if (!context) {
      throw new ImageCompressionError('ENCODE_FAILED', 'Canvas 2D context is unavailable');
    }

    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';
    context.drawImage(image.source, 0, 0, targetWidth, targetHeight);

    return new Promise<Blob | null>((resolve) => {
      if (typeof canvas.toBlob !== 'function') {
        resolve(null);
        return;
      }
      canvas.toBlob((blob) => resolve(blob), mimeType, quality);
    });
  }

  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(targetWidth, targetHeight);
    const context = canvas.getContext('2d');
    if (!context) {
      throw new ImageCompressionError('ENCODE_FAILED', 'OffscreenCanvas 2D context is unavailable');
    }
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';
    context.drawImage(image.source, 0, 0, targetWidth, targetHeight);
    return canvas.convertToBlob({ type: mimeType, quality });
  }

  throw new ImageCompressionError(
    'ENCODE_FAILED',
    'Canvas encoding is unavailable in this environment',
  );
}

async function encodeWithFallback(
  encode: (input: ImageCanvasEncoderInput) => Promise<Blob | null>,
  image: DecodedImageSource,
  targetWidth: number,
  targetHeight: number,
  preferredMimeType: 'image/webp' | 'image/jpeg',
  quality: number,
): Promise<{ blob: Blob; mimeType: 'image/webp' | 'image/jpeg' }> {
  const candidates: readonly ('image/webp' | 'image/jpeg')[] =
    preferredMimeType === 'image/webp' ? ['image/webp', 'image/jpeg'] : ['image/jpeg'];

  for (const candidate of candidates) {
    const blob = await encode({
      image,
      targetWidth,
      targetHeight,
      mimeType: candidate,
      quality,
    });

    if (blob !== null && blob.size > 0) {
      const normalizedBlobType = blob.type.toLowerCase();
      if (candidate === 'image/webp' && normalizedBlobType && normalizedBlobType !== 'image/webp') {
        // Browser fell back silently (e.g. PNG) because WebP encoding is unsupported.
        continue;
      }
      const resolvedMime: 'image/webp' | 'image/jpeg' =
        normalizedBlobType === 'image/jpeg'
          ? 'image/jpeg'
          : normalizedBlobType === 'image/webp'
            ? 'image/webp'
            : candidate;
      return { blob, mimeType: resolvedMime };
    }
  }

  throw new ImageCompressionError('ENCODE_FAILED', 'Unable to compress image');
}

export async function compressImageFile(
  file: File,
  options: CompressImageOptions = {},
): Promise<CompressedImageResult> {
  const normalizedMime = file.type.trim().toLowerCase();
  if (!isAllowedMimeType('image', normalizedMime)) {
    throw new ImageCompressionError(
      'UNSUPPORTED_MIME',
      `Unsupported image MIME type: ${file.type || 'unknown'}`,
    );
  }

  const maxDimensionPx = options.maxDimensionPx ?? ATTACHMENT_LIMITS.MAX_IMAGE_DIMENSION_PX;
  const maxBytes = options.maxBytes ?? ATTACHMENT_LIMITS.MAX_IMAGE_BYTES;
  const initialQuality = Math.min(1, Math.max(0.1, options.quality ?? DEFAULT_IMAGE_QUALITY));
  const preferredMimeType = options.preferredMimeType ?? 'image/webp';
  const decodeImage = options.decodeImage ?? defaultDecodeImage;
  const encodeImage = options.encodeImage ?? defaultEncodeImage;

  const decoded = await decodeImage(file);

  try {
    const { width, height } = computeClampedDimensions(
      decoded.width,
      decoded.height,
      maxDimensionPx,
    );

    let encoded = await encodeWithFallback(
      encodeImage,
      decoded,
      width,
      height,
      preferredMimeType,
      initialQuality,
    );

    if (encoded.blob.size > maxBytes) {
      for (const fallbackQuality of QUALITY_FALLBACK_STEPS) {
        if (fallbackQuality >= initialQuality) {
          continue;
        }
        const retry = await encodeWithFallback(
          encodeImage,
          decoded,
          width,
          height,
          encoded.mimeType,
          fallbackQuality,
        );
        encoded = retry;
        if (encoded.blob.size <= maxBytes) {
          break;
        }
      }
    }

    if (encoded.blob.size > maxBytes) {
      throw new ImageCompressionError(
        'SIZE_EXCEEDED',
        `Compressed image size (${encoded.blob.size} bytes) exceeds limit of ${maxBytes} bytes`,
      );
    }

    const finalBlob =
      encoded.blob.type === encoded.mimeType
        ? encoded.blob
        : new Blob([encoded.blob], { type: encoded.mimeType });

    return {
      blob: finalBlob,
      mimeType: encoded.mimeType,
      fileName: normalizeCompressedFileName(file.name, encoded.mimeType),
      width,
      height,
      sizeBytes: finalBlob.size,
    };
  } finally {
    decoded.close?.();
  }
}
