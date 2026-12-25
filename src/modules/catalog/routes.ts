import { Router, type NextFunction, type Response } from 'express';
import { AppError } from '@/src/lib/errors/app-error';
import { createServerAdminSupabaseClient } from '@/src/lib/supabase/server';
import { buildInternalEan13Barcode, isValidBarcodeFormat } from '@/src/lib/utils/barcode';
import {
  barcodeTemplateSchema,
  brandCreateSchema,
  brandUpdateSchema,
  categoryCreateSchema,
  categoryUpdateSchema,
  colorCreateSchema,
  colorUpdateSchema,
  paginationSchema,
  parseWithAppError,
  productCreateSchema,
  productUpdateSchema,
  sizeCreateSchema,
  sizeUpdateSchema,
  skuSettingsUpdateSchema,
  variantCreateSchema,
  variantUpdateSchema,
} from '@/src/lib/validation/schemas';
import { canViewCostData } from '@/src/lib/permissions/rbac';
import {
  requireAuthAndPermission,
  type AuthenticatedRequest,
} from '@/src/modules/auth/server-guard';
import { mapPostgresError, requireUuid, writePhase3Audit } from '@/src/modules/inventory/shared';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VARIANT_BALANCE_CHUNK_SIZE = 100;

function sanitizeCatalogSearchTerm(raw: string): string {
  return raw
    .trim()
    .replace(/[,()*\\]/g, ' ')
    .replace(/[%_]/g, '')
    .replace(/\s+/g, ' ')
    .slice(0, 80)
    .trim();
}

async function validateProductImageFileId(
  adminClient: ReturnType<typeof createServerAdminSupabaseClient>,
  fileId: string,
): Promise<string> {
  const cleanId = requireUuid(fileId);
  const { data: fileRow, error } = await adminClient
    .from('file_metadata')
    .select('id, entity_type, mime_type, deleted_at')
    .eq('id', cleanId)
    .maybeSingle();
  if (error) throw mapPostgresError(error);
  if (!fileRow || fileRow.deleted_at) {
    throw new AppError('VALIDATION_FAILED', {
      details: { imageFileId: ['Uploaded image file could not be found.'] },
      messages: {
        en: 'Uploaded image file could not be found or was deleted.',
        km: 'រកមិនឃើញឯកសាររូបភាពដែលបានផ្ទុកឡើង ឬត្រូវបានលុបហើយ។',
      },
    });
  }
  if (fileRow.entity_type !== 'PRODUCT' && fileRow.entity_type !== 'VARIANT') {
    throw new AppError('VALIDATION_FAILED', {
      details: { imageFileId: ['File must be uploaded as PRODUCT or VARIANT image.'] },
      messages: {
        en: 'Attached file is not a product or variant image.',
        km: 'ឯកសារដែលភ្ជាប់មិនមែនជារូបភាពទំនិញទេ។',
      },
    });
  }
  if (!String(fileRow.mime_type ?? '').toLowerCase().startsWith('image/')) {
    throw new AppError('FILE_TYPE_NOT_ALLOWED');
  }
  return cleanId;
}

async function linkImageFileMetadataEntity(
  adminClient: ReturnType<typeof createServerAdminSupabaseClient>,
  fileId: string | null | undefined,
  entityType: 'PRODUCT' | 'VARIANT',
  entityId: string,
) {
  if (!fileId) return;
  await adminClient
    .from('file_metadata')
    .update({ entity_type: entityType, entity_id: entityId, updated_at: new Date().toISOString() })
    .eq('id', fileId)
    .is('deleted_at', null);
}

async function resolveCatalogImageSignedUrls(
  adminClient: ReturnType<typeof createServerAdminSupabaseClient>,
  fileIds: ReadonlySet<string>,
): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  if (fileIds.size === 0) return result;

  const idList = Array.from(fileIds);
  const { data: rows, error } = await adminClient
    .from('file_metadata')
    .select('id, bucket_name, storage_path')
    .in('id', idList)
    .is('deleted_at', null);
  if (error || !rows || rows.length === 0) return result;

  const byBucket = new Map<string, Array<{ id: string; storagePath: string }>>();
  for (const r of rows) {
    const bucket = String(r.bucket_name ?? 'retailpro-private');
    const storagePath = String(r.storage_path ?? '');
    if (!storagePath) continue;
    const list = byBucket.get(bucket) ?? [];
    list.push({ id: String(r.id), storagePath });
    byBucket.set(bucket, list);
  }

  const TTL_SECONDS = 3600;
  for (const [bucket, items] of byBucket.entries()) {
    const storageBucket = adminClient.storage?.from(bucket);
    if (!storageBucket) continue;

    if (typeof storageBucket.createSignedUrls === 'function') {
      const { data: signedList } = await storageBucket.createSignedUrls(
        items.map((x) => x.storagePath),
        TTL_SECONDS,
      );
      if (Array.isArray(signedList)) {
        for (let i = 0; i < items.length; i += 1) {
          const item = items[i];
          const signedEntry = signedList[i];
          if (item && signedEntry?.signedUrl) {
            result.set(item.id, signedEntry.signedUrl);
          }
        }
      }
    } else if (typeof storageBucket.createSignedUrl === 'function') {
      await Promise.all(
        items.map(async (item) => {
          const { data: signed } = await storageBucket.createSignedUrl(item.storagePath, TTL_SECONDS);
          if (signed?.signedUrl) {
            result.set(item.id, signed.signedUrl);
          }
        }),
      );
    }
  }

  return result;
}

function isMissingProductImageColumnError(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  const msg = String(error.message ?? '').toLowerCase();
  return (
    (error.code === '42703' || error.code === 'PGRST204' || msg.includes('does not exist')) &&
    (msg.includes('image_file_id') || msg.includes('image_url'))
  );
}

export async function queryCatalogProducts(options: {
  page: number;
  pageSize: number;
  categoryId?: string | null;
  brandId?: string | null;
  isActive?: boolean | null;
  search?: string | null;
  includeWac?: boolean;
  warehouseId?: string | null;
  compact?: boolean;
  variantIds?: readonly string[] | null;
}) {
  const includeWac = options.includeWac === true;
  const compact = options.compact === true;
  const adminClient = createServerAdminSupabaseClient();
  const from = (options.page - 1) * options.pageSize;
  const to = from + options.pageSize - 1;
  const variantSelect = includeWac
    ? 'id, sku, is_active, min_stock_pcs, color_id, size_id, image_file_id, image_url, current_wac_usd, location_override_id, colors(code, name_en, name_km, hex_code), sizes(code, name_en, name_km)'
    : 'id, sku, is_active, min_stock_pcs, color_id, size_id, image_file_id, image_url, location_override_id, colors(code, name_en, name_km, hex_code), sizes(code, name_en, name_km)';

  const compactProductColumnsWithImages =
    'id, sku, barcode, name_en, name_km, category_id, brand_id, retail_price_usd, retail_price_khr, wholesale_price_usd, wholesale_price_khr, default_location_id, image_file_id, image_url, is_active, created_at';
  const compactProductColumnsLegacy =
    'id, sku, barcode, name_en, name_km, category_id, brand_id, retail_price_usd, retail_price_khr, wholesale_price_usd, wholesale_price_khr, default_location_id, is_active, created_at';

  let matchedVariantProductIds: string[] = [];
  const sanitizedSearch = options.search ? sanitizeCatalogSearchTerm(options.search) : '';
  if (sanitizedSearch) {
    let variantSearchQuery = adminClient
      .from('product_variants')
      .select('product_id');
    if (typeof (variantSearchQuery as { ilike?: unknown }).ilike === 'function') {
      variantSearchQuery = variantSearchQuery.ilike('sku', `%${sanitizedSearch}%`);
    }
    const { data: matchedVariants, error: varSearchErr } = await variantSearchQuery.limit(50);
    if (!varSearchErr && Array.isArray(matchedVariants)) {
      matchedVariantProductIds = Array.from(
        new Set(
          matchedVariants
            .map((row) => (row as { product_id?: unknown }).product_id)
            .filter((pid): pid is string => typeof pid === 'string' && UUID_REGEX.test(pid)),
        ),
      );
    }
  }

  let explicitProductIds: string[] | null = null;
  if (options.variantIds && options.variantIds.length > 0) {
    const cleanVariantIds = Array.from(
      new Set(options.variantIds.filter((vid) => UUID_REGEX.test(vid))),
    ).slice(0, 50);
    if (cleanVariantIds.length === 0) {
      return { products: [], total: 0, page: options.page, pageSize: options.pageSize };
    }
    const { data: varRows, error: varLookupErr } = await adminClient
      .from('product_variants')
      .select('product_id')
      .in('id', cleanVariantIds);
    if (varLookupErr) throw mapPostgresError(varLookupErr);
    explicitProductIds = Array.from(
      new Set(
        (varRows ?? [])
          .map((row) => (row as { product_id?: unknown }).product_id)
          .filter((pid): pid is string => typeof pid === 'string' && UUID_REGEX.test(pid)),
      ),
    );
    if (explicitProductIds.length === 0) {
      return { products: [], total: 0, page: options.page, pageSize: options.pageSize };
    }
  }

  const runProductQuery = async (cols: string) => {
    let q = adminClient
      .from('products')
      .select(
        `${cols}, categories(name_en, name_km), brands(name_en, name_km), product_variants(${variantSelect})`,
        { count: 'exact' },
      )
      .order('created_at', { ascending: false })
      .range(from, to);

    if (options.categoryId) q = q.eq('category_id', options.categoryId);
    if (options.brandId) q = q.eq('brand_id', options.brandId);
    if (options.isActive !== null && options.isActive !== undefined) q = q.eq('is_active', options.isActive);
    if (explicitProductIds) q = q.in('id', explicitProductIds);
    if (sanitizedSearch && typeof (q as { or?: unknown }).or === 'function') {
      const orParts = [
        `sku.ilike.%${sanitizedSearch}%`,
        `barcode.ilike.%${sanitizedSearch}%`,
        `name_en.ilike.%${sanitizedSearch}%`,
        `name_km.ilike.%${sanitizedSearch}%`,
      ];
      if (matchedVariantProductIds.length > 0) {
        orParts.push(`id.in.(${matchedVariantProductIds.join(',')})`);
      }
      q = q.or(orParts.join(','));
    }

    return q;
  };

  let { data, count, error } = await runProductQuery(
    compact ? compactProductColumnsWithImages : '*',
  );
  if (compact && isMissingProductImageColumnError(error)) {
    const legacyRes = await runProductQuery(compactProductColumnsLegacy);
    data = legacyRes.data;
    count = legacyRes.count;
    error = legacyRes.error;
  }
  if (error) throw mapPostgresError(error);

  const productRows = (data ?? []) as unknown as Array<Record<string, unknown>>;

  const variantIds: string[] = [];
  const imageFileIds = new Set<string>();
  for (const row of productRows) {
    if (typeof row.image_file_id === 'string' && UUID_REGEX.test(row.image_file_id)) {
      imageFileIds.add(row.image_file_id);
    }
    const rawVars = (row.product_variants ?? []) as Array<{ id?: unknown; image_file_id?: unknown }>;
    for (const v of rawVars) {
      if (v.id) variantIds.push(String(v.id));
      if (typeof v.image_file_id === 'string' && UUID_REGEX.test(v.image_file_id)) {
        imageFileIds.add(v.image_file_id);
      }
    }
  }

  const stockByVariant = new Map<string, number>();
  const signedImageUrlByFileIdPromise = resolveCatalogImageSignedUrls(adminClient, imageFileIds);

  if (variantIds.length > 0) {
    const chunks: string[][] = [];
    for (let i = 0; i < variantIds.length; i += VARIANT_BALANCE_CHUNK_SIZE) {
      chunks.push(variantIds.slice(i, i + VARIANT_BALANCE_CHUNK_SIZE));
    }

    const balanceResults = await Promise.all(
      chunks.map(async (chunk) => {
        let balQuery = adminClient
          .from('inventory_balances')
          .select('variant_id, quantity_pcs')
          .eq('stock_condition', 'AVAILABLE');
        if (options.warehouseId) {
          balQuery = balQuery.eq('warehouse_id', options.warehouseId);
        }
        if (typeof (balQuery as { gt?: unknown }).gt === 'function') {
          balQuery = balQuery.gt('quantity_pcs', 0);
        }
        const { data: balances, error: balErr } = await balQuery.in('variant_id', chunk);
        if (balErr) throw mapPostgresError(balErr);
        return balances ?? [];
      }),
    );

    for (const balances of balanceResults) {
      for (const b of balances) {
        stockByVariant.set(b.variant_id, (stockByVariant.get(b.variant_id) ?? 0) + b.quantity_pcs);
      }
    }
  }

  const signedImageUrlByFileId = await signedImageUrlByFileIdPromise;

  const products = productRows.map((row) => {
    const catRel = row.categories as { name_en?: string; name_km?: string } | null;
    const brandRel = row.brands as { name_en?: string; name_km?: string } | null;
    const rawVariants = (row.product_variants ?? []) as Array<Record<string, unknown>>;

    const variants = rawVariants.map((v) => {
      const cRel = v.colors as { code?: string; name_en?: string; name_km?: string; hex_code?: string | null } | null;
      const sRel = v.sizes as { code?: string; name_en?: string; name_km?: string } | null;
      const vid = String(v.id);
      const varImageFileId = (v.image_file_id as string | null) ?? null;
      const varExternalImageUrl = (v.image_url as string | null) ?? null;
      const varResolvedImageUrl =
        (varImageFileId ? signedImageUrlByFileId.get(varImageFileId) : undefined) ??
        varExternalImageUrl ??
        null;
      return {
        id: vid,
        productId: String(row.id),
        colorId: String(v.color_id),
        colorCode: cRel?.code,
        colorNameEn: cRel?.name_en,
        colorNameKm: cRel?.name_km,
        colorHex: cRel?.hex_code ?? null,
        sizeId: String(v.size_id),
        sizeCode: sRel?.code,
        sizeNameEn: sRel?.name_en,
        sizeNameKm: sRel?.name_km,
        sku: String(v.sku),
        imageFileId: varImageFileId,
        imageUrl: varResolvedImageUrl,
        externalImageUrl: varExternalImageUrl,
        minStockPcs: Number(v.min_stock_pcs ?? 0),
        weightKgOverride: null,
        lengthCmOverride: null,
        widthCmOverride: null,
        heightCmOverride: null,
        volumeCm3Override: null,
        locationOverrideId: (v.location_override_id as string | null) ?? null,
        ...(includeWac ? { currentWacUsd: Number(v.current_wac_usd ?? 0) } : {}),
        isActive: Boolean(v.is_active),
        totalAvailablePcs: stockByVariant.get(vid) ?? 0,
      };
    });

    const totalAvailablePcs = variants.reduce((acc, v) => acc + (v.totalAvailablePcs ?? 0), 0);
    const prodImageFileId = (row.image_file_id as string | null) ?? null;
    const prodExternalImageUrl = (row.image_url as string | null) ?? null;
    const prodResolvedImageUrl =
      (prodImageFileId ? signedImageUrlByFileId.get(prodImageFileId) : undefined) ??
      prodExternalImageUrl ??
      null;

    return {
      id: String(row.id),
      sku: String(row.sku),
      barcode: (row.barcode as string | null) ?? null,
      nameEn: String(row.name_en),
      nameKm: String(row.name_km),
      descriptionEn: (row.description_en as string | null) ?? null,
      descriptionKm: (row.description_km as string | null) ?? null,
      categoryId: String(row.category_id),
      categoryNameEn: catRel?.name_en,
      categoryNameKm: catRel?.name_km,
      brandId: (row.brand_id as string | null) ?? null,
      brandNameEn: brandRel?.name_en ?? null,
      brandNameKm: brandRel?.name_km ?? null,
      retailPriceUsd: Number(row.retail_price_usd),
      retailPriceKhr: Number(row.retail_price_khr),
      wholesalePriceUsd: Number(row.wholesale_price_usd),
      wholesalePriceKhr: Number(row.wholesale_price_khr),
      weightKg: row.weight_kg != null ? Number(row.weight_kg) : null,
      lengthCm: row.length_cm != null ? Number(row.length_cm) : null,
      widthCm: row.width_cm != null ? Number(row.width_cm) : null,
      heightCm: row.height_cm != null ? Number(row.height_cm) : null,
      volumeCm3: row.volume_cm3 != null ? Number(row.volume_cm3) : null,
      defaultLocationId: (row.default_location_id as string | null) ?? null,
      imageFileId: prodImageFileId,
      imageUrl: prodResolvedImageUrl,
      externalImageUrl: prodExternalImageUrl,
      isActive: Boolean(row.is_active),
      variants,
      variantCount: variants.length,
      totalAvailablePcs,
    };
  });

  return {
    products,
    total: count ?? 0,
    page: options.page,
    pageSize: options.pageSize,
  };
}

export function createPhase3CatalogRouter(): Router {
  const router = Router();

  // 1. Catalog Reference Metadata (brands, categories, colors, sizes, sku settings, locations)
  router.get(
    '/catalog/meta',
    requireAuthAndPermission('products.view'),
    async (_req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const [brandsRes, categoriesRes, colorsRes, sizesRes, skuRes, locationsRes, whRes] =
          await Promise.all([
            adminClient.from('brands').select('*').order('name_en', { ascending: true }),
            adminClient.from('categories').select('*').order('name_en', { ascending: true }),
            adminClient.from('colors').select('*').order('name_en', { ascending: true }),
            adminClient.from('sizes').select('*').order('sort_order', { ascending: true }),
            adminClient.from('sku_settings').select('*').eq('id', 1).single(),
            adminClient
              .from('warehouse_locations')
              .select('*')
              .order('location_code', { ascending: true }),
            adminClient.from('warehouses').select('id, code, name_en, name_km').eq('code', 'WH-MAIN').single(),
          ]);

        if (brandsRes.error) throw mapPostgresError(brandsRes.error);
        if (categoriesRes.error) throw mapPostgresError(categoriesRes.error);
        if (colorsRes.error) throw mapPostgresError(colorsRes.error);
        if (sizesRes.error) throw mapPostgresError(sizesRes.error);

        res.json({
          ok: true,
          warehouse: whRes.data,
          skuSettings: skuRes.data
            ? {
                defaultProductPrefix: skuRes.data.default_product_prefix,
                numericDigitLength: skuRes.data.numeric_digit_length,
                variantSeparator: skuRes.data.variant_separator,
                nextSequenceNumber: Number(skuRes.data.next_sequence_number),
              }
            : null,
          brands: (brandsRes.data ?? []).map((b) => ({
            id: b.id,
            code: b.code,
            nameEn: b.name_en,
            nameKm: b.name_km,
            descriptionEn: b.description_en,
            descriptionKm: b.description_km,
            isActive: b.is_active,
          })),
          categories: (categoriesRes.data ?? []).map((c) => ({
            id: c.id,
            code: c.code,
            skuPrefix: c.sku_prefix,
            parentId: c.parent_id,
            nameEn: c.name_en,
            nameKm: c.name_km,
            isActive: c.is_active,
          })),
          colors: (colorsRes.data ?? []).map((c) => ({
            id: c.id,
            code: c.code,
            nameEn: c.name_en,
            nameKm: c.name_km,
            hexCode: c.hex_code,
            isActive: c.is_active,
          })),
          sizes: (sizesRes.data ?? []).map((s) => ({
            id: s.id,
            code: s.code,
            nameEn: s.name_en,
            nameKm: s.name_km,
            sortOrder: s.sort_order,
            isActive: s.is_active,
          })),
          locations: (locationsRes.data ?? []).map((l) => ({
            id: l.id,
            warehouseId: l.warehouse_id,
            locationCode: l.location_code,
            rack: l.rack,
            shelf: l.shelf,
            bin: l.bin,
            maxPcsCapacity: l.max_pcs_capacity,
            maxVolumeCm3: l.max_volume_cm3 ? Number(l.max_volume_cm3) : null,
            maxWeightKg: l.max_weight_kg ? Number(l.max_weight_kg) : null,
            isActive: l.is_active,
          })),
        });
      } catch (error) {
        next(error);
      }
    },
  );

  // 1b. Categories list for Purchasing & Reports selectors
  router.get(
    '/categories',
    requireAuthAndPermission(['products.view', 'purchases.view', 'reports.view', 'inventory.view']),
    async (_req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('categories')
          .select('*')
          .order('name_en', { ascending: true });

        if (error) throw mapPostgresError(error);

        res.json({
          ok: true,
          categories: (data ?? []).map((c) => ({
            id: c.id,
            code: c.code,
            skuPrefix: c.sku_prefix,
            parentId: c.parent_id,
            nameEn: c.name_en,
            nameKm: c.name_km,
            isActive: c.is_active,
          })),
        });
      } catch (error) {
        next(error);
      }
    },
  );

  // 2. Brands CRUD (prevent delete, duplicate check via unique index)
  router.post(
    '/catalog/brands',
    requireAuthAndPermission('products.create'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const body = parseWithAppError(brandCreateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();

        const { data, error } = await adminClient
          .from('brands')
          .insert({
            code: body.code.toUpperCase(),
            name_en: body.nameEn,
            name_km: body.nameKm,
            description_en: body.descriptionEn || null,
            description_km: body.descriptionKm || null,
            is_active: body.isActive,
          })
          .select('id')
          .single();

        if (error || !data) throw mapPostgresError(error);

        await writePhase3Audit({
          actorUserId: auth.userId,
          action: 'CREATE',
          module: 'brands',
          recordId: data.id,
          afterValue: body,
        });

        res.status(201).json({ ok: true, id: data.id });
      } catch (error) {
        next(error);
      }
    },
  );

  router.patch(
    '/catalog/brands/:id',
    requireAuthAndPermission('products.edit'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const id = requireUuid(req.params.id);
        const body = parseWithAppError(brandUpdateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();

        const patch: Record<string, unknown> = {};
        if (body.code !== undefined) patch.code = body.code.toUpperCase();
        if (body.nameEn !== undefined) patch.name_en = body.nameEn;
        if (body.nameKm !== undefined) patch.name_km = body.nameKm;
        if (body.descriptionEn !== undefined) patch.description_en = body.descriptionEn || null;
        if (body.descriptionKm !== undefined) patch.description_km = body.descriptionKm || null;
        if (body.isActive !== undefined) patch.is_active = body.isActive;

        const { error } = await adminClient.from('brands').update(patch).eq('id', id);
        if (error) throw mapPostgresError(error);

        await writePhase3Audit({
          actorUserId: auth.userId,
          action: 'UPDATE',
          module: 'brands',
          recordId: id,
          afterValue: patch,
        });

        res.json({ ok: true });
      } catch (error) {
        next(error);
      }
    },
  );

  router.delete(
    '/catalog/brands/:id',
    requireAuthAndPermission('products.delete'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const id = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();

        const [{ data: existing }, { count: prodCount }] = await Promise.all([
          adminClient.from('brands').select('id, code, name_en').eq('id', id).maybeSingle(),
          adminClient.from('products').select('id', { count: 'exact', head: true }).eq('brand_id', id),
        ]);
        if (!existing) throw new AppError('NOT_FOUND');
        if ((prodCount ?? 0) > 0) {
          throw new AppError('REFERENCED_RECORD_PROTECTED');
        }

        const { error } = await adminClient.from('brands').delete().eq('id', id);
        if (error) throw mapPostgresError(error);

        await writePhase3Audit({
          actorUserId: auth.userId,
          action: 'DELETE',
          module: 'brands',
          recordId: id,
          beforeValue: existing,
        });

        res.json({ ok: true });
      } catch (error) {
        next(error);
      }
    },
  );

  // 3. Categories CRUD (parent/child, historical reference delete guard)
  router.post(
    '/catalog/categories',
    requireAuthAndPermission('products.create'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const body = parseWithAppError(categoryCreateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();

        const { data, error } = await adminClient
          .from('categories')
          .insert({
            code: body.code.toUpperCase(),
            sku_prefix: body.skuPrefix.toUpperCase(),
            parent_id: body.parentId ?? null,
            name_en: body.nameEn,
            name_km: body.nameKm,
            is_active: body.isActive,
          })
          .select('id')
          .single();

        if (error || !data) throw mapPostgresError(error);

        await writePhase3Audit({
          actorUserId: auth.userId,
          action: 'CREATE',
          module: 'categories',
          recordId: data.id,
          afterValue: body,
        });

        res.status(201).json({ ok: true, id: data.id });
      } catch (error) {
        next(error);
      }
    },
  );

  router.patch(
    '/catalog/categories/:id',
    requireAuthAndPermission('products.edit'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const id = requireUuid(req.params.id);
        const body = parseWithAppError(categoryUpdateSchema, req.body);
        if (body.parentId === id) {
          throw new AppError('VALIDATION_FAILED', {
            details: { parentId: ['Category cannot be its own parent'] },
          });
        }
        const adminClient = createServerAdminSupabaseClient();
        const patch: Record<string, unknown> = {};
        if (body.code !== undefined) patch.code = body.code.toUpperCase();
        if (body.skuPrefix !== undefined) patch.sku_prefix = body.skuPrefix.toUpperCase();
        if (body.parentId !== undefined) patch.parent_id = body.parentId;
        if (body.nameEn !== undefined) patch.name_en = body.nameEn;
        if (body.nameKm !== undefined) patch.name_km = body.nameKm;
        if (body.isActive !== undefined) patch.is_active = body.isActive;

        const { error } = await adminClient.from('categories').update(patch).eq('id', id);
        if (error) throw mapPostgresError(error);

        await writePhase3Audit({
          actorUserId: auth.userId,
          action: 'UPDATE',
          module: 'categories',
          recordId: id,
          afterValue: patch,
        });

        res.json({ ok: true });
      } catch (error) {
        next(error);
      }
    },
  );

  router.delete(
    '/catalog/categories/:id',
    requireAuthAndPermission('products.delete'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const id = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();
        const [{ count: prodCount }, { count: childCount }] = await Promise.all([
          adminClient
            .from('products')
            .select('id', { count: 'exact', head: true })
            .eq('category_id', id),
          adminClient
            .from('categories')
            .select('id', { count: 'exact', head: true })
            .eq('parent_id', id),
        ]);

        if ((prodCount ?? 0) > 0 || (childCount ?? 0) > 0) {
          throw new AppError('REFERENCED_RECORD_PROTECTED');
        }

        const { error } = await adminClient.from('categories').delete().eq('id', id);
        if (error) throw mapPostgresError(error);
        res.json({ ok: true });
      } catch (error) {
        next(error);
      }
    },
  );

  // 4. Colors & Sizes
  router.post(
    '/catalog/colors',
    requireAuthAndPermission('products.create'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const body = parseWithAppError(colorCreateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('colors')
          .insert({
            code: body.code.toUpperCase(),
            name_en: body.nameEn,
            name_km: body.nameKm,
            hex_code: body.hexCode || null,
          })
          .select('id')
          .single();

        if (error || !data) throw mapPostgresError(error);
        res.status(201).json({ ok: true, id: data.id });
      } catch (error) {
        next(error);
      }
    },
  );

  router.patch(
    '/catalog/colors/:id',
    requireAuthAndPermission('products.edit'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const id = requireUuid(req.params.id);
        const body = parseWithAppError(colorUpdateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();

        const { data: existing } = await adminClient.from('colors').select('*').eq('id', id).maybeSingle();
        if (!existing) throw new AppError('NOT_FOUND');

        const patch: Record<string, unknown> = {};
        if (body.code !== undefined) patch.code = body.code.toUpperCase();
        if (body.nameEn !== undefined) patch.name_en = body.nameEn;
        if (body.nameKm !== undefined) patch.name_km = body.nameKm;
        if (body.hexCode !== undefined) patch.hex_code = body.hexCode || null;
        if (body.isActive !== undefined) patch.is_active = body.isActive;

        const { error } = await adminClient.from('colors').update(patch).eq('id', id);
        if (error) throw mapPostgresError(error);

        await writePhase3Audit({
          actorUserId: auth.userId,
          action: 'UPDATE',
          module: 'colors',
          recordId: id,
          beforeValue: existing,
          afterValue: patch,
        });

        res.json({ ok: true });
      } catch (error) {
        next(error);
      }
    },
  );

  router.delete(
    '/catalog/colors/:id',
    requireAuthAndPermission('products.delete'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const id = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();

        const [{ data: existing }, { count: varCount }] = await Promise.all([
          adminClient.from('colors').select('id, code, name_en').eq('id', id).maybeSingle(),
          adminClient
            .from('product_variants')
            .select('id', { count: 'exact', head: true })
            .eq('color_id', id),
        ]);
        if (!existing) throw new AppError('NOT_FOUND');
        if ((varCount ?? 0) > 0) {
          throw new AppError('REFERENCED_RECORD_PROTECTED');
        }

        const { error } = await adminClient.from('colors').delete().eq('id', id);
        if (error) throw mapPostgresError(error);

        await writePhase3Audit({
          actorUserId: auth.userId,
          action: 'DELETE',
          module: 'colors',
          recordId: id,
          beforeValue: existing,
        });

        res.json({ ok: true });
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    '/catalog/sizes',
    requireAuthAndPermission('products.create'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const body = parseWithAppError(sizeCreateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('sizes')
          .insert({
            code: body.code.toUpperCase(),
            name_en: body.nameEn,
            name_km: body.nameKm,
            sort_order: body.sortOrder,
          })
          .select('id')
          .single();

        if (error || !data) throw mapPostgresError(error);
        res.status(201).json({ ok: true, id: data.id });
      } catch (error) {
        next(error);
      }
    },
  );

  router.patch(
    '/catalog/sizes/:id',
    requireAuthAndPermission('products.edit'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const id = requireUuid(req.params.id);
        const body = parseWithAppError(sizeUpdateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();

        const { data: existing } = await adminClient.from('sizes').select('*').eq('id', id).maybeSingle();
        if (!existing) throw new AppError('NOT_FOUND');

        const patch: Record<string, unknown> = {};
        if (body.code !== undefined) patch.code = body.code.toUpperCase();
        if (body.nameEn !== undefined) patch.name_en = body.nameEn;
        if (body.nameKm !== undefined) patch.name_km = body.nameKm;
        if (body.sortOrder !== undefined) patch.sort_order = body.sortOrder;
        if (body.isActive !== undefined) patch.is_active = body.isActive;

        const { error } = await adminClient.from('sizes').update(patch).eq('id', id);
        if (error) throw mapPostgresError(error);

        await writePhase3Audit({
          actorUserId: auth.userId,
          action: 'UPDATE',
          module: 'sizes',
          recordId: id,
          beforeValue: existing,
          afterValue: patch,
        });

        res.json({ ok: true });
      } catch (error) {
        next(error);
      }
    },
  );

  router.delete(
    '/catalog/sizes/:id',
    requireAuthAndPermission('products.delete'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const id = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();

        const [{ data: existing }, { count: varCount }] = await Promise.all([
          adminClient.from('sizes').select('id, code, name_en').eq('id', id).maybeSingle(),
          adminClient
            .from('product_variants')
            .select('id', { count: 'exact', head: true })
            .eq('size_id', id),
        ]);
        if (!existing) throw new AppError('NOT_FOUND');
        if ((varCount ?? 0) > 0) {
          throw new AppError('REFERENCED_RECORD_PROTECTED');
        }

        const { error } = await adminClient.from('sizes').delete().eq('id', id);
        if (error) throw mapPostgresError(error);

        await writePhase3Audit({
          actorUserId: auth.userId,
          action: 'DELETE',
          module: 'sizes',
          recordId: id,
          beforeValue: existing,
        });

        res.json({ ok: true });
      } catch (error) {
        next(error);
      }
    },
  );

  // 5. SKU Settings & Concurrency-Safe SKU Generator
  router.patch(
    '/catalog/sku-settings',
    requireAuthAndPermission('settings.manage', { requireAal2: true }),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const body = parseWithAppError(skuSettingsUpdateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { error } = await adminClient
          .from('sku_settings')
          .update({
            default_product_prefix: body.defaultProductPrefix.toUpperCase(),
            numeric_digit_length: body.numericDigitLength,
            variant_separator: body.variantSeparator,
          })
          .eq('id', 1);

        if (error) throw mapPostgresError(error);

        await writePhase3Audit({
          actorUserId: auth.userId,
          action: 'SETTINGS_CHANGE',
          module: 'sku_settings',
          recordId: '1',
          afterValue: body,
        });

        res.json({ ok: true });
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    '/catalog/sku-generate',
    requireAuthAndPermission('products.create'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const entityType = req.body?.entityType === 'VARIANT' ? 'VARIANT' : 'PRODUCT';
        const { data, error } = await adminClient.rpc('generate_next_sku', {
          p_entity_type: entityType,
          p_category_prefix:
            typeof req.body?.categoryPrefix === 'string' ? req.body.categoryPrefix : null,
          p_color_code: typeof req.body?.colorCode === 'string' ? req.body.colorCode : null,
          p_size_code: typeof req.body?.sizeCode === 'string' ? req.body.sizeCode : null,
          p_product_sku: typeof req.body?.productSku === 'string' ? req.body.productSku : null,
        });

        if (error) throw mapPostgresError(error);
        res.json({ ok: true, sku: String(data) });
      } catch (error) {
        next(error);
      }
    },
  );

  // 6. Products List, Details, Create & Update
  router.get(
    '/products',
    requireAuthAndPermission(['products.view', 'purchases.view', 'reports.view', 'inventory.view']),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const query = parseWithAppError(paginationSchema, req.query);
        const categoryId =
          typeof req.query.categoryId === 'string' && req.query.categoryId ? req.query.categoryId : null;
        const brandId =
          typeof req.query.brandId === 'string' && req.query.brandId ? req.query.brandId : null;
        const activeFilter =
          req.query.isActive === 'true' ? true : req.query.isActive === 'false' ? false : null;
        const warehouseId =
          typeof req.query.warehouseId === 'string' && req.query.warehouseId.trim()
            ? requireUuid(req.query.warehouseId.trim())
            : null;

        const includeWac = canViewCostData(req.auth!.effectivePermissions);
        const result = await queryCatalogProducts({
          page: query.page,
          pageSize: query.pageSize,
          categoryId,
          brandId,
          isActive: activeFilter,
          search: query.search,
          includeWac,
          warehouseId,
        });

        res.json({ ok: true, ...result });
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    '/products',
    requireAuthAndPermission('products.create'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const body = parseWithAppError(productCreateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();

        if (body.barcode && !isValidBarcodeFormat(body.barcode)) {
          throw new AppError('VALIDATION_FAILED', {
            details: { barcode: ['Invalid barcode format or EAN-13 check digit'] },
          });
        }

        const { data: catRow } = await adminClient
          .from('categories')
          .select('id, sku_prefix')
          .eq('id', body.categoryId)
          .single();
        if (!catRow) {
          throw new AppError('VALIDATION_FAILED', { details: { categoryId: ['Invalid category'] } });
        }

        let resolvedSku = body.sku?.trim().toUpperCase() ?? '';
        if (resolvedSku) {
          const { data: priorSku } = await adminClient
            .from('issued_sku_registry')
            .select('sku')
            .eq('sku', resolvedSku)
            .maybeSingle();
          if (priorSku) {
            throw new AppError('CONFLICT_DUPLICATE', {
              messages: {
                en: 'SKU has already been issued and retired SKUs cannot be reused.',
                km: 'លេខកូដ SKU នេះធ្លាប់បានប្រើរួចហើយ និងមិនអាចប្រើឡើងវិញបានទេ។',
              },
            });
          }
        } else {
          const { data: genSku, error: skuErr } = await adminClient.rpc('generate_next_sku', {
            p_entity_type: 'PRODUCT',
            p_category_prefix: catRow.sku_prefix,
          });
          if (skuErr || !genSku) throw mapPostgresError(skuErr);
          resolvedSku = String(genSku);
        }

        const computedVolume =
          body.volumeCm3 ??
          (body.lengthCm != null && body.widthCm != null && body.heightCm != null
            ? Number((body.lengthCm * body.widthCm * body.heightCm).toFixed(2))
            : null);

        const validatedImageFileId = body.imageFileId
          ? await validateProductImageFileId(adminClient, body.imageFileId)
          : null;
        const resolvedExternalImageUrl = body.imageUrl?.trim() || null;

        const baseProductInsert: Record<string, unknown> = {
          sku: resolvedSku,
          barcode: body.barcode?.trim() || null,
          name_en: body.nameEn,
          name_km: body.nameKm,
          description_en: body.descriptionEn || null,
          description_km: body.descriptionKm || null,
          category_id: body.categoryId,
          brand_id: body.brandId || null,
          retail_price_usd: body.retailPriceUsd,
          retail_price_khr: body.retailPriceKhr,
          wholesale_price_usd: body.wholesalePriceUsd,
          wholesale_price_khr: body.wholesalePriceKhr,
          weight_kg: body.weightKg ?? null,
          length_cm: body.lengthCm ?? null,
          width_cm: body.widthCm ?? null,
          height_cm: body.heightCm ?? null,
          volume_cm3: computedVolume,
          default_location_id: body.defaultLocationId || null,
          is_active: body.isActive,
          created_by: auth.userId,
          updated_by: auth.userId,
        };
        if (validatedImageFileId) {
          baseProductInsert.image_file_id = validatedImageFileId;
        }
        if (resolvedExternalImageUrl) {
          baseProductInsert.image_url = resolvedExternalImageUrl;
        }

        const { data: inserted, error } = await adminClient
          .from('products')
          .insert(baseProductInsert)
          .select('id, sku')
          .single();

        if (isMissingProductImageColumnError(error)) {
          throw new AppError('VALIDATION_FAILED', {
            messages: {
              en: 'Please apply database migration 0046_product_images_and_file_links.sql before saving master product images.',
              km: 'សូមដំណើរការ Migration 0046_product_images_and_file_links.sql ជាមុនសិន ដើម្បីរក្សាទុករូបភាពទំនិញមេ។',
            },
          });
        }
        if (error || !inserted) throw mapPostgresError(error);

        await linkImageFileMetadataEntity(adminClient, validatedImageFileId, 'PRODUCT', inserted.id);

        await writePhase3Audit({
          actorUserId: auth.userId,
          action: 'CREATE',
          module: 'products',
          recordId: inserted.id,
          afterValue: {
            sku: inserted.sku,
            nameEn: body.nameEn,
            barcode: body.barcode || null,
            imageFileId: validatedImageFileId,
            imageUrl: resolvedExternalImageUrl,
          },
        });

        res.status(201).json({ ok: true, id: inserted.id, sku: inserted.sku });
      } catch (error) {
        next(error);
      }
    },
  );

  router.patch(
    '/products/:id',
    requireAuthAndPermission('products.edit'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const productId = requireUuid(req.params.id);
        const body = parseWithAppError(productUpdateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();

        const { data: existing, error: findErr } = await adminClient
          .from('products')
          .select('*')
          .eq('id', productId)
          .single();
        if (findErr || !existing) throw new AppError('NOT_FOUND');

        if (body.barcode && !isValidBarcodeFormat(body.barcode)) {
          throw new AppError('VALIDATION_FAILED', {
            details: { barcode: ['Invalid barcode format or EAN-13 check digit'] },
          });
        }

        if (body.sku && body.sku.trim().toUpperCase() !== existing.sku) {
          const nextSku = body.sku.trim().toUpperCase();
          const { data: priorSku } = await adminClient
            .from('issued_sku_registry')
            .select('sku')
            .eq('sku', nextSku)
            .maybeSingle();
          if (priorSku) {
            throw new AppError('CONFLICT_DUPLICATE');
          }
        }

        let validatedImageFileId: string | null | undefined;
        if (body.imageFileId !== undefined) {
          validatedImageFileId = body.imageFileId
            ? await validateProductImageFileId(adminClient, body.imageFileId)
            : null;
        }

        const patch: Record<string, unknown> = { updated_by: auth.userId };
        if (body.sku !== undefined && body.sku) patch.sku = body.sku.trim().toUpperCase();
        if (body.barcode !== undefined) patch.barcode = body.barcode?.trim() || null;
        if (body.nameEn !== undefined) patch.name_en = body.nameEn;
        if (body.nameKm !== undefined) patch.name_km = body.nameKm;
        if (body.descriptionEn !== undefined) patch.description_en = body.descriptionEn || null;
        if (body.descriptionKm !== undefined) patch.description_km = body.descriptionKm || null;
        if (body.categoryId !== undefined) patch.category_id = body.categoryId;
        if (body.brandId !== undefined) patch.brand_id = body.brandId || null;
        if (body.retailPriceUsd !== undefined) patch.retail_price_usd = body.retailPriceUsd;
        if (body.retailPriceKhr !== undefined) patch.retail_price_khr = body.retailPriceKhr;
        if (body.wholesalePriceUsd !== undefined) patch.wholesale_price_usd = body.wholesalePriceUsd;
        if (body.wholesalePriceKhr !== undefined) patch.wholesale_price_khr = body.wholesalePriceKhr;
        if (body.weightKg !== undefined) patch.weight_kg = body.weightKg;
        if (body.lengthCm !== undefined) patch.length_cm = body.lengthCm;
        if (body.widthCm !== undefined) patch.width_cm = body.widthCm;
        if (body.heightCm !== undefined) patch.height_cm = body.heightCm;
        if (body.volumeCm3 !== undefined) patch.volume_cm3 = body.volumeCm3;
        if (body.defaultLocationId !== undefined) patch.default_location_id = body.defaultLocationId || null;
        if (validatedImageFileId !== undefined) patch.image_file_id = validatedImageFileId;
        if (body.imageUrl !== undefined) patch.image_url = body.imageUrl?.trim() || null;
        if (body.isActive !== undefined) patch.is_active = body.isActive;

        const { error } = await adminClient.from('products').update(patch).eq('id', productId);
        if (isMissingProductImageColumnError(error)) {
          throw new AppError('VALIDATION_FAILED', {
            messages: {
              en: 'Please apply database migration 0046_product_images_and_file_links.sql before saving master product images.',
              km: 'សូមដំណើរការ Migration 0046_product_images_and_file_links.sql ជាមុនសិន ដើម្បីរក្សាទុករូបភាពទំនិញមេ។',
            },
          });
        }
        if (error) throw mapPostgresError(error);

        if (validatedImageFileId) {
          await linkImageFileMetadataEntity(adminClient, validatedImageFileId, 'PRODUCT', productId);
        }

        const priceChanged =
          body.retailPriceUsd !== undefined ||
          body.retailPriceKhr !== undefined ||
          body.wholesalePriceUsd !== undefined ||
          body.wholesalePriceKhr !== undefined;

        await writePhase3Audit({
          actorUserId: auth.userId,
          action: priceChanged ? 'PRICE_CHANGE' : 'UPDATE',
          module: 'products',
          recordId: productId,
          beforeValue: {
            retailPriceUsd: existing.retail_price_usd,
            wholesalePriceUsd: existing.wholesale_price_usd,
            isActive: existing.is_active,
          },
          afterValue: patch,
        });

        res.json({ ok: true });
      } catch (error) {
        next(error);
      }
    },
  );

  router.delete(
    '/products/:id',
    requireAuthAndPermission('products.delete'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const productId = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();

        const [{ data: existing }, { count: variantCount }] = await Promise.all([
          adminClient.from('products').select('id, sku, name_en').eq('id', productId).maybeSingle(),
          adminClient
            .from('product_variants')
            .select('id', { count: 'exact', head: true })
            .eq('product_id', productId),
        ]);
        if (!existing) throw new AppError('NOT_FOUND');
        if ((variantCount ?? 0) > 0) {
          throw new AppError('REFERENCED_RECORD_PROTECTED', {
            messages: {
              en: 'Cannot delete a product that has variants or transaction history. Deactivate it instead.',
              km: 'មិនអាចលុបផលិតផលដែលមាន Variants ឬប្រវត្តិប្រតិបត្តិការបានទេ។ សូមបិទដំណើរការជំនួសវិញ។',
            },
          });
        }

        const { error } = await adminClient.from('products').delete().eq('id', productId);
        if (error) throw mapPostgresError(error);

        await writePhase3Audit({
          actorUserId: auth.userId,
          action: 'DELETE',
          module: 'products',
          recordId: productId,
          beforeValue: existing,
        });

        res.json({ ok: true });
      } catch (error) {
        next(error);
      }
    },
  );

  // 7. Manual Product Variant Creation & Update (Never auto-generated)
  router.post(
    '/products/:id/variants',
    requireAuthAndPermission('products.create'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const productId = requireUuid(req.params.id);
        const body = parseWithAppError(variantCreateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();

        const [{ data: prod }, { data: clr }, { data: sz }] = await Promise.all([
          adminClient.from('products').select('id, sku').eq('id', productId).single(),
          adminClient.from('colors').select('id, code').eq('id', body.colorId).single(),
          adminClient.from('sizes').select('id, code').eq('id', body.sizeId).single(),
        ]);

        if (!prod || !clr || !sz) {
          throw new AppError('NOT_FOUND');
        }

        let resolvedSku = body.sku?.trim().toUpperCase() ?? '';
        if (resolvedSku) {
          const { data: priorSku } = await adminClient
            .from('issued_sku_registry')
            .select('sku')
            .eq('sku', resolvedSku)
            .maybeSingle();
          if (priorSku) {
            throw new AppError('CONFLICT_DUPLICATE');
          }
        } else {
          const { data: genSku, error: skuErr } = await adminClient.rpc('generate_next_sku', {
            p_entity_type: 'VARIANT',
            p_product_sku: prod.sku,
            p_color_code: clr.code,
            p_size_code: sz.code,
          });
          if (skuErr || !genSku) throw mapPostgresError(skuErr);
          resolvedSku = String(genSku);
        }

        const validatedImageFileId = body.imageFileId
          ? await validateProductImageFileId(adminClient, body.imageFileId)
          : null;

        const { data: inserted, error } = await adminClient
          .from('product_variants')
          .insert({
            product_id: productId,
            color_id: body.colorId,
            size_id: body.sizeId,
            sku: resolvedSku,
            image_file_id: validatedImageFileId,
            image_url: body.imageUrl?.trim() || null,
            min_stock_pcs: body.minStockPcs,
            weight_kg_override: body.weightKgOverride ?? null,
            length_cm_override: body.lengthCmOverride ?? null,
            width_cm_override: body.widthCmOverride ?? null,
            height_cm_override: body.heightCmOverride ?? null,
            volume_cm3_override: body.volumeCm3Override ?? null,
            location_override_id: body.locationOverrideId || null,
            is_active: body.isActive,
          })
          .select('id, sku')
          .single();

        if (error || !inserted) throw mapPostgresError(error);

        await linkImageFileMetadataEntity(adminClient, validatedImageFileId, 'VARIANT', inserted.id);

        await writePhase3Audit({
          actorUserId: auth.userId,
          action: 'CREATE',
          module: 'product_variants',
          recordId: inserted.id,
          afterValue: {
            productId,
            sku: inserted.sku,
            colorId: body.colorId,
            sizeId: body.sizeId,
            imageFileId: validatedImageFileId,
          },
        });

        res.status(201).json({ ok: true, id: inserted.id, sku: inserted.sku });
      } catch (error) {
        next(error);
      }
    },
  );

  router.patch(
    '/variants/:id',
    requireAuthAndPermission('products.edit'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const variantId = requireUuid(req.params.id);
        const body = parseWithAppError(variantUpdateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();

        let validatedImageFileId: string | null | undefined;
        if (body.imageFileId !== undefined) {
          validatedImageFileId = body.imageFileId
            ? await validateProductImageFileId(adminClient, body.imageFileId)
            : null;
        }

        const patch: Record<string, unknown> = {};
        if (validatedImageFileId !== undefined) patch.image_file_id = validatedImageFileId;
        if (body.imageUrl !== undefined) patch.image_url = body.imageUrl?.trim() || null;
        if (body.minStockPcs !== undefined) patch.min_stock_pcs = body.minStockPcs;
        if (body.weightKgOverride !== undefined) patch.weight_kg_override = body.weightKgOverride;
        if (body.lengthCmOverride !== undefined) patch.length_cm_override = body.lengthCmOverride;
        if (body.widthCmOverride !== undefined) patch.width_cm_override = body.widthCmOverride;
        if (body.heightCmOverride !== undefined) patch.height_cm_override = body.heightCmOverride;
        if (body.volumeCm3Override !== undefined) patch.volume_cm3_override = body.volumeCm3Override;
        if (body.locationOverrideId !== undefined) patch.location_override_id = body.locationOverrideId || null;
        if (body.isActive !== undefined) patch.is_active = body.isActive;

        const { error } = await adminClient.from('product_variants').update(patch).eq('id', variantId);
        if (error) throw mapPostgresError(error);

        if (validatedImageFileId) {
          await linkImageFileMetadataEntity(adminClient, validatedImageFileId, 'VARIANT', variantId);
        }

        await writePhase3Audit({
          actorUserId: auth.userId,
          action: 'UPDATE',
          module: 'product_variants',
          recordId: variantId,
          afterValue: patch,
        });

        res.json({ ok: true });
      } catch (error) {
        next(error);
      }
    },
  );

  router.delete(
    '/variants/:id',
    requireAuthAndPermission('products.delete'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const variantId = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();

        const [
          { data: existing },
          { count: balCount },
          { count: movCount },
          { count: saleItemCount },
          { count: poItemCount },
          { count: adjItemCount },
          { count: cntItemCount },
        ] = await Promise.all([
          adminClient.from('product_variants').select('id, sku, product_id').eq('id', variantId).maybeSingle(),
          adminClient.from('inventory_balances').select('id', { count: 'exact', head: true }).eq('variant_id', variantId),
          adminClient.from('stock_movements').select('id', { count: 'exact', head: true }).eq('variant_id', variantId),
          adminClient.from('sale_items').select('id', { count: 'exact', head: true }).eq('variant_id', variantId),
          adminClient.from('purchase_order_items').select('id', { count: 'exact', head: true }).eq('variant_id', variantId),
          adminClient.from('stock_adjustment_items').select('id', { count: 'exact', head: true }).eq('variant_id', variantId),
          adminClient.from('stock_count_items').select('id', { count: 'exact', head: true }).eq('variant_id', variantId),
        ]);

        if (!existing) throw new AppError('NOT_FOUND');
        if (
          (balCount ?? 0) > 0 ||
          (movCount ?? 0) > 0 ||
          (saleItemCount ?? 0) > 0 ||
          (poItemCount ?? 0) > 0 ||
          (adjItemCount ?? 0) > 0 ||
          (cntItemCount ?? 0) > 0
        ) {
          throw new AppError('REFERENCED_RECORD_PROTECTED', {
            messages: {
              en: 'Cannot delete a variant with stock or transaction history. Deactivate it instead.',
              km: 'មិនអាចលុប Variant ដែលមានប្រវត្តិស្តុក ឬប្រតិបត្តិការបានទេ។ សូមបិទដំណើរការជំនួសវិញ។',
            },
          });
        }

        const { error } = await adminClient.from('product_variants').delete().eq('id', variantId);
        if (error) throw mapPostgresError(error);

        await writePhase3Audit({
          actorUserId: auth.userId,
          action: 'DELETE',
          module: 'product_variants',
          recordId: variantId,
          beforeValue: existing,
        });

        res.json({ ok: true });
      } catch (error) {
        next(error);
      }
    },
  );

  // 8. Barcode Generator & Label Templates
  router.post(
    '/barcode/generate',
    requireAuthAndPermission('products.create'),
    async (_req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        for (let attempt = 0; attempt < 10; attempt++) {
          const candidate = buildInternalEan13Barcode();
          const { data } = await adminClient
            .from('products')
            .select('id')
            .eq('barcode', candidate)
            .maybeSingle();
          if (!data) {
            res.json({ ok: true, barcode: candidate });
            return;
          }
        }
        throw new AppError('INTERNAL_ERROR');
      } catch (error) {
        next(error);
      }
    },
  );

  router.get(
    '/barcode/templates',
    requireAuthAndPermission('products.view'),
    async (_req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('barcode_label_templates')
          .select('*')
          .order('is_default', { ascending: false })
          .order('name', { ascending: true });

        if (error) throw mapPostgresError(error);
        res.json({
          ok: true,
          templates: (data ?? []).map((t) => ({
            id: t.id,
            name: t.name,
            presetCode: t.preset_code,
            widthMm: Number(t.width_mm),
            heightMm: Number(t.height_mm),
            columns: t.columns,
            columnGapMm: Number(t.column_gap_mm),
            marginTopMm: Number(t.margin_top_mm),
            marginRightMm: Number(t.margin_right_mm),
            marginBottomMm: Number(t.margin_bottom_mm),
            marginLeftMm: Number(t.margin_left_mm),
            paddingMm: Number(t.padding_mm),
            fontSizePt: Number(t.font_size_pt),
            textPosition: t.text_position,
            textAlign: t.text_align,
            showName: t.show_name,
            showSku: t.show_sku,
            showPrice: t.show_price,
            isDefault: t.is_default,
            isActive: t.is_active,
          })),
        });
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    '/barcode/templates',
    requireAuthAndPermission('products.edit'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const body = parseWithAppError(barcodeTemplateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();

        if (body.isDefault) {
          await adminClient.from('barcode_label_templates').update({ is_default: false }).neq('id', '00000000-0000-0000-0000-000000000000');
        }

        const { data, error } = await adminClient
          .from('barcode_label_templates')
          .insert({
            name: body.name,
            preset_code: body.presetCode,
            width_mm: body.widthMm,
            height_mm: body.heightMm,
            columns: body.columns,
            column_gap_mm: body.columnGapMm,
            margin_top_mm: body.marginTopMm,
            margin_right_mm: body.marginRightMm,
            margin_bottom_mm: body.marginBottomMm,
            margin_left_mm: body.marginLeftMm,
            padding_mm: body.paddingMm,
            font_size_pt: body.fontSizePt,
            text_position: body.textPosition,
            text_align: body.textAlign,
            show_name: body.showName,
            show_sku: body.showSku,
            show_price: body.showPrice,
            is_default: body.isDefault,
            created_by: auth.userId,
          })
          .select('id')
          .single();

        if (error || !data) throw mapPostgresError(error);
        res.status(201).json({ ok: true, id: data.id });
      } catch (error) {
        next(error);
      }
    },
  );

  return router;
}
