import { apiFetch } from '@/src/lib/api/client';
import type { Locale } from '@/src/types/domain';

export type ProductMediaMimeType = 'image/jpeg' | 'image/png' | 'image/webp';

export interface CompressedProductMedia {
  previewUrl: string;
  blob: Blob;
  mimeType: ProductMediaMimeType;
  filename: string;
}

const MAX_DIMENSION_PX = 1024;
const MAX_UPLOAD_BYTES = 4_500_000;

function inferOutputFilename(
  originalFilename: string | undefined,
  mimeType: ProductMediaMimeType,
): string {
  const ext = mimeType === 'image/png' ? 'png' : mimeType === 'image/webp' ? 'webp' : 'jpg';
  const trimmed = originalFilename?.trim();
  if (!trimmed) {
    return `product-${Date.now()}.${ext}`;
  }
  const base = trimmed.replace(/\.[a-z0-9]+$/i, '').replace(/[^\w.-]+/g, '_');
  return `${base || `product-${Date.now()}`}.${ext}`;
}

function loadFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(new Error('Failed to read image file'));
    reader.readAsDataURL(file);
  });
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Image decode failed'));
    img.src = src;
  });
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  mimeType: ProductMediaMimeType,
  quality: number,
): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), mimeType, quality);
  });
}

export async function compressProductImageFile(
  file: File,
  locale: Locale = 'en',
): Promise<CompressedProductMedia> {
  if (!file.type || !file.type.startsWith('image/')) {
    throw new Error(
      locale === 'km'
        ? 'សូមជ្រើសរើសឯកសាររូបភាពតែប៉ុណ្ណោះ (JPG, PNG, WEBP)។'
        : 'Please select a valid image file (JPG, PNG, or WEBP).',
    );
  }

  const rawDataUrl = await loadFileAsDataUrl(file);
  const preferredMime: ProductMediaMimeType =
    file.type === 'image/png'
      ? 'image/png'
      : file.type === 'image/webp'
        ? 'image/webp'
        : 'image/jpeg';

  try {
    const img = await loadImageElement(rawDataUrl);
    const maxSide = Math.max(img.width || 1, img.height || 1);
    const scale = Math.min(1, MAX_DIMENSION_PX / maxSide);
    const width = Math.max(1, Math.round((img.width || 800) * scale));
    const height = Math.max(1, Math.round((img.height || 800) * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');

    if (ctx) {
      ctx.drawImage(img, 0, 0, width, height);

      const candidateModes: Array<{ mimeType: ProductMediaMimeType; quality: number }> =
        preferredMime === 'image/png'
          ? [
              { mimeType: 'image/png', quality: 0.92 },
              { mimeType: 'image/webp', quality: 0.84 },
              { mimeType: 'image/jpeg', quality: 0.82 },
            ]
          : preferredMime === 'image/webp'
            ? [
                { mimeType: 'image/webp', quality: 0.84 },
                { mimeType: 'image/jpeg', quality: 0.82 },
                { mimeType: 'image/jpeg', quality: 0.7 },
              ]
            : [
                { mimeType: 'image/jpeg', quality: 0.84 },
                { mimeType: 'image/jpeg', quality: 0.72 },
              ];

      for (const attempt of candidateModes) {
        const blob = await canvasToBlob(canvas, attempt.mimeType, attempt.quality);
        if (!blob || blob.size <= 0) continue;
        if (blob.size <= MAX_UPLOAD_BYTES || attempt === candidateModes[candidateModes.length - 1]) {
          const previewUrl = canvas.toDataURL(attempt.mimeType, attempt.quality);
          return {
            previewUrl: previewUrl.startsWith('data:image/') ? previewUrl : rawDataUrl,
            blob,
            mimeType: attempt.mimeType,
            filename: inferOutputFilename(file.name, attempt.mimeType),
          };
        }
      }
    }
  } catch {
    // Fallback to raw file if canvas conversion is not supported
  }

  if (file.size > MAX_UPLOAD_BYTES) {
    throw new Error(
      locale === 'km'
        ? 'ទំហំរូបភាពធំពេក។ សូមជ្រើសរើសរូបភាពក្រោម 4.5MB។'
        : 'Image file is too large. Please select an image smaller than 4.5MB.',
    );
  }

  return {
    previewUrl: rawDataUrl,
    blob: file,
    mimeType: preferredMime,
    filename: inferOutputFilename(file.name, preferredMime),
  };
}

export async function uploadProductMediaToPrivateStorage(params: {
  file: File;
  accessToken: string;
  locale: Locale;
  entityType: 'PRODUCT' | 'VARIANT';
  entityId?: string | null;
}): Promise<{ fileId: string; previewUrl: string }> {
  const { file, accessToken, locale, entityType, entityId } = params;
  const compressed = await compressProductImageFile(file, locale);

  const signed = await apiFetch<{
    ok: true;
    signedUrl: string;
    storagePath: string;
    originalFilename?: string;
  }>('/api/files/signed-upload-url', {
    method: 'POST',
    accessToken,
    locale,
    body: {
      originalFilename: compressed.filename,
      mimeType: compressed.mimeType,
      sizeBytes: Math.max(1, compressed.blob.size),
      entityType,
      entityId: entityId || null,
    },
  });

  const putRes = await fetch(signed.signedUrl, {
    method: 'PUT',
    headers: { 'Content-Type': compressed.mimeType },
    body: compressed.blob,
  });

  if (!putRes.ok) {
    throw new Error(
      locale === 'km'
        ? `ផ្ទុករូបភាពទៅ Storage មិនបានជោគជ័យ (${putRes.status})`
        : `Failed to upload image to storage (${putRes.status})`,
    );
  }

  const confirmed = await apiFetch<{
    ok: true;
    file: { id: string };
  }>('/api/files/confirm-upload', {
    method: 'POST',
    accessToken,
    locale,
    body: {
      storagePath: signed.storagePath,
      originalFilename: signed.originalFilename || compressed.filename,
      mimeType: compressed.mimeType,
      entityType,
      entityId: entityId || null,
    },
  });

  return {
    fileId: confirmed.file.id,
    previewUrl: compressed.previewUrl,
  };
}
