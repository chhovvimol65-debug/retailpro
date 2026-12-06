import crypto from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export const SUPABASE_URL = process.env.SUPABASE_URL?.trim() || '';
export const SUPABASE_ANON_KEY =
  process.env.SUPABASE_ANON_KEY?.trim() ||
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() ||
  process.env.VITE_SUPABASE_ANON_KEY?.trim() ||
  '';
export const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() || '';

export const ALLOW_DB_TESTS = Boolean(SUPABASE_URL && SUPABASE_SERVICE_ROLE_KEY);
export const ALLOW_ANON_DB_TESTS = Boolean(ALLOW_DB_TESTS && SUPABASE_ANON_KEY);

export function createServiceRoleClient(): SupabaseClient {
  return createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

export function createAnonClient(): SupabaseClient {
  return createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

export function createAuthedUserClient(accessToken: string): SupabaseClient {
  return createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    global: {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    },
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

export interface CreatedDbTestUser {
  userId: string;
  email: string;
  password: string;
  username: string;
  roleKey: string;
}

export interface DbBaseContext {
  warehouseId: string;
  locationId: string;
  categoryId: string;
  colorId: string;
  sizeId: string;
  cashMethodId: string;
  bankMethodId: string;
  shippingProviderId: string;
}

export async function createDbTestUser(
  admin: SupabaseClient,
  roleKey: 'admin' | 'manager' | 'cashier' | 'stock_keeper',
  label: string,
  cleanupUserIds: string[],
): Promise<CreatedDbTestUser> {
  const { data: roleRow, error: roleErr } = await admin
    .from('roles')
    .select('id')
    .eq('role_key', roleKey)
    .single();
  if (roleErr || !roleRow) {
    throw new Error(`Role '${roleKey}' not found in roles table: ${roleErr?.message}`);
  }

  const suffix = crypto.randomUUID().slice(0, 8);
  const email = `db-${label}-${suffix}@retailpro.local`;
  const password = 'DbTestPassword!123';
  const username = `db_${label}_${suffix}`.slice(0, 30).toLowerCase();

  const { data, error } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { username, full_name_en: `DB ${label}` },
  });
  if (error || !data.user) {
    throw new Error(`Failed creating test auth user ${label}: ${error?.message}`);
  }
  cleanupUserIds.push(data.user.id);

  const { error: profErr } = await admin.from('user_profiles').insert({
    id: data.user.id,
    username,
    email,
    full_name_en: `DB Test ${label}`,
    full_name_km: `តេស្ត ${label}`,
    role_id: roleRow.id,
    is_active: true,
  });
  if (profErr) {
    throw new Error(`Failed inserting user_profiles for ${label}: ${profErr.message}`);
  }

  return {
    userId: data.user.id,
    email,
    password,
    username,
    roleKey,
  };
}

export async function cleanupDbTestUsers(
  admin: SupabaseClient | undefined,
  userIds: string[],
): Promise<void> {
  if (!admin) return;
  for (const uid of userIds) {
    await admin.from('user_sessions').delete().eq('user_id', uid);
    await admin.auth.admin.deleteUser(uid).catch(() => undefined);
  }
}

export async function ensureBaseCatalogAndSeedData(
  admin: SupabaseClient,
): Promise<DbBaseContext> {
  const { data: wh, error: whErr } = await admin
    .from('warehouses')
    .select('id')
    .limit(1)
    .single();
  if (whErr || !wh) throw new Error(`Warehouse missing (seed.sql required): ${whErr?.message}`);
  const warehouseId = wh.id as string;

  let { data: loc } = await admin
    .from('warehouse_locations')
    .select('id')
    .eq('warehouse_id', warehouseId)
    .limit(1)
    .maybeSingle();
  if (!loc) {
    const { data: createdLoc, error: locErr } = await admin
      .from('warehouse_locations')
      .insert({
        warehouse_id: warehouseId,
        location_code: `LOC-DBT-${crypto.randomUUID().slice(0, 6)}`,
        rack: 'R9',
        shelf: 'S1',
        bin: 'B1',
        max_pcs_capacity: 500,
      })
      .select('id')
      .single();
    if (locErr || !createdLoc) throw new Error(`Failed creating test location: ${locErr?.message}`);
    loc = createdLoc;
  }

  let { data: cat } = await admin.from('categories').select('id').limit(1).maybeSingle();
  if (!cat) {
    const { data: createdCat, error: catErr } = await admin
      .from('categories')
      .insert({
        code: `CAT-DBT-${crypto.randomUUID().slice(0, 6).toUpperCase()}`,
        sku_prefix: 'DBT',
        name_en: 'DB Test Category',
        name_km: 'ប្រភេទសាកល្បង',
      })
      .select('id')
      .single();
    if (catErr || !createdCat) throw new Error(`Failed creating test category: ${catErr?.message}`);
    cat = createdCat;
  }

  let { data: col } = await admin.from('colors').select('id').limit(1).maybeSingle();
  if (!col) {
    const { data: createdCol, error: colErr } = await admin
      .from('colors')
      .insert({
        code: `C${crypto.randomUUID().slice(0, 4).toUpperCase()}`,
        name_en: 'Black',
        name_km: 'ខ្មៅ',
        hex_code: '#111827',
      })
      .select('id')
      .single();
    if (colErr || !createdCol) throw new Error(`Failed creating test color: ${colErr?.message}`);
    col = createdCol;
  }

  let { data: sz } = await admin.from('sizes').select('id').limit(1).maybeSingle();
  if (!sz) {
    const { data: createdSz, error: szErr } = await admin
      .from('sizes')
      .insert({
        code: `S${crypto.randomUUID().slice(0, 4).toUpperCase()}`,
        name_en: 'Medium',
        name_km: 'កណ្តាល',
      })
      .select('id')
      .single();
    if (szErr || !createdSz) throw new Error(`Failed creating test size: ${szErr?.message}`);
    sz = createdSz;
  }

  const { data: cashPm, error: cashPmErr } = await admin
    .from('payment_methods')
    .select('id')
    .eq('code', 'CASH')
    .single();
  if (cashPmErr || !cashPm) {
    throw new Error(`CASH payment_methods row missing (seed_phase6.sql required): ${cashPmErr?.message}`);
  }

  const { data: bankPm, error: bankPmErr } = await admin
    .from('payment_methods')
    .select('id')
    .eq('affects_cash_session', false)
    .eq('is_active', true)
    .limit(1)
    .single();
  if (bankPmErr || !bankPm) {
    throw new Error(`Bank/Non-cash payment_methods row missing: ${bankPmErr?.message}`);
  }

  let { data: sp } = await admin
    .from('shipping_providers')
    .select('id')
    .eq('is_active', true)
    .limit(1)
    .maybeSingle();
  if (!sp) {
    const { data: createdSp, error: spErr } = await admin
      .from('shipping_providers')
      .insert({
        code: `SP-${crypto.randomUUID().slice(0, 5).toUpperCase()}`,
        name_en: 'J&T Test Express',
        name_km: 'J&T សាកល្បង',
        is_active: true,
      })
      .select('id')
      .single();
    if (spErr || !createdSp) throw new Error(`Failed creating test shipping provider: ${spErr?.message}`);
    sp = createdSp;
  }

  return {
    warehouseId,
    locationId: loc.id as string,
    categoryId: cat.id as string,
    colorId: col.id as string,
    sizeId: sz.id as string,
    cashMethodId: cashPm.id as string,
    bankMethodId: bankPm.id as string,
    shippingProviderId: sp.id as string,
  };
}

export async function createSeededVariant(
  admin: SupabaseClient,
  base: DbBaseContext,
  actorUserId: string,
  initialQtyPcs: number,
  unitPriceUsd = 25,
): Promise<{ productId: string; variantId: string }> {
  const suffix = crypto.randomUUID().slice(0, 8).toUpperCase();
  const { data: prod, error: prodErr } = await admin
    .from('products')
    .insert({
      sku: `DBP-${suffix}`,
      name_en: `DB Bag ${suffix}`,
      name_km: `កាបូប ${suffix}`,
      category_id: base.categoryId,
      retail_price_usd: unitPriceUsd,
      retail_price_khr: unitPriceUsd * 4100,
      wholesale_price_usd: Math.max(1, unitPriceUsd - 5),
      wholesale_price_khr: Math.max(1, unitPriceUsd - 5) * 4100,
      created_by: actorUserId,
    })
    .select('id')
    .single();
  if (prodErr || !prod) throw new Error(`Failed inserting product: ${prodErr?.message}`);

  const { data: variant, error: varErr } = await admin
    .from('product_variants')
    .insert({
      product_id: prod.id,
      color_id: base.colorId,
      size_id: base.sizeId,
      sku: `DBV-${suffix}`,
      current_wac_usd: 10,
    })
    .select('id')
    .single();
  if (varErr || !variant) throw new Error(`Failed inserting variant: ${varErr?.message}`);

  if (initialQtyPcs > 0) {
    const { error: movErr } = await admin.rpc('apply_stock_movement', {
      p_variant_id: variant.id,
      p_warehouse_id: base.warehouseId,
      p_location_id: base.locationId,
      p_stock_condition: 'AVAILABLE',
      p_movement_type: 'ADJUSTMENT_IN',
      p_quantity_delta_pcs: initialQtyPcs,
      p_unit_cost_usd_snapshot: 10,
      p_fx_rate_snapshot: 4100,
      p_reference_type: 'DB_TEST_SEED',
      p_reference_id: crypto.randomUUID(),
      p_reference_number: `SEED-${suffix}`,
      p_reason_id: null,
      p_reason_snapshot: {},
      p_notes: 'Real DB test stock seed',
      p_actor_user_id: actorUserId,
    });
    if (movErr) throw new Error(`Failed seeding stock: ${movErr.message}`);
  }

  return {
    productId: prod.id as string,
    variantId: variant.id as string,
  };
}

export async function createRegisterAndOpenSession(
  admin: SupabaseClient,
  warehouseId: string,
  ownerUserId: string,
): Promise<{ registerId: string; cashSessionId: string }> {
  const suffix = crypto.randomUUID().slice(0, 6).toUpperCase();
  const { data: reg, error: regErr } = await admin
    .from('cash_registers')
    .insert({
      code: `REG-${suffix}`,
      name_en: `Test Register ${suffix}`,
      name_km: `ម៉ាស៊ីនគិតលុយ ${suffix}`,
      warehouse_id: warehouseId,
    })
    .select('id')
    .single();
  if (regErr || !reg) throw new Error(`Failed creating cash register: ${regErr?.message}`);

  const { data: sessionId, error: sessErr } = await admin.rpc('open_cash_session', {
    p_register_id: reg.id,
    p_session_number: `CS-${suffix}-${Date.now()}`,
    p_opening_usd: 100,
    p_opening_khr: 400000,
    p_actor_user_id: ownerUserId,
  });
  if (sessErr || !sessionId) throw new Error(`Failed opening cash session: ${sessErr?.message}`);

  return {
    registerId: reg.id as string,
    cashSessionId: sessionId as string,
  };
}

export async function getVariantStock(
  admin: SupabaseClient,
  variantId: string,
  warehouseId: string,
  condition: 'AVAILABLE' | 'DAMAGED' | 'RETURN_PENDING' = 'AVAILABLE',
): Promise<number> {
  const { data, error } = await admin
    .from('inventory_balances')
    .select('quantity_pcs')
    .eq('variant_id', variantId)
    .eq('warehouse_id', warehouseId)
    .eq('stock_condition', condition);
  if (error) throw new Error(`Failed querying stock balance: ${error.message}`);
  return (data ?? []).reduce((sum, row) => sum + Number(row.quantity_pcs ?? 0), 0);
}
