import { apiFetch } from '@/src/lib/api/client';
import type { Locale } from '@/src/types/domain';

export interface CompressedWaybillImage {
  previewUrl: string;
  imageBase64: string;
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
}

function base64ToBlob(base64: string, mimeType: string): Blob {
  const clean = base64.includes(',') ? (base64.split(',')[1] ?? '') : base64;
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType });
}

function inferWaybillFilename(
  originalFilename: string | undefined,
  mimeType: CompressedWaybillImage['mimeType'],
): string {
  const ext =
    mimeType === 'image/png' ? 'png' : mimeType === 'image/webp' ? 'webp' : 'jpg';
  const trimmed = originalFilename?.trim();
  if (!trimmed) {
    return `waybill-${Date.now()}.${ext}`;
  }
  const base = trimmed.replace(/\.[a-z0-9]+$/i, '');
  return `${base || `waybill-${Date.now()}`}.${ext}`;
}

export async function uploadWaybillPhotoToPrivateStorage(params: {
  compressed: CompressedWaybillImage;
  accessToken: string;
  locale: Locale;
  entityId?: string | null;
  originalFilename?: string;
}): Promise<{ fileId: string }> {
  const { compressed, accessToken, locale, entityId, originalFilename } = params;
  const blob = base64ToBlob(compressed.imageBase64, compressed.mimeType);
  const filename = inferWaybillFilename(originalFilename, compressed.mimeType);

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
      originalFilename: filename,
      mimeType: compressed.mimeType,
      sizeBytes: Math.max(1, blob.size),
      entityType: 'COURIER_WAYBILL',
      entityId: entityId || null,
    },
  });

  const putRes = await fetch(signed.signedUrl, {
    method: 'PUT',
    headers: { 'Content-Type': compressed.mimeType },
    body: blob,
  });
  if (!putRes.ok) {
    throw new Error(
      locale === 'km'
        ? `ផ្ទុករូបថតប័ណ្ណដឹកទៅ Storage មិនបានជោគជ័យ (${putRes.status})`
        : `Failed to upload waybill photo to storage (${putRes.status})`,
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
      originalFilename: signed.originalFilename || filename,
      mimeType: compressed.mimeType,
      entityType: 'COURIER_WAYBILL',
      entityId: entityId || null,
    },
  });

  return { fileId: confirmed.file.id };
}

export async function fetchWaybillSignedReadUrl(params: {
  fileId: string;
  accessToken: string;
  locale: Locale;
}): Promise<string> {
  const res = await apiFetch<{ ok: true; signedUrl: string }>(
    `/api/files/${params.fileId}/signed-url`,
    {
      accessToken: params.accessToken,
      locale: params.locale,
    },
  );
  return res.signedUrl;
}
