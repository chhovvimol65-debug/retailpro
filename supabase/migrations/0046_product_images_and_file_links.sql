-- ============================================================================
-- Migration 0046: Product Master Images & File Metadata Indexes
-- Adds nullable image_file_id and image_url columns to public.products so
-- master products can attach either uploaded private storage files or URLs,
-- matching public.product_variants, with zero impact on existing records.
-- ============================================================================

ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS image_file_id UUID REFERENCES public.file_metadata(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS image_url TEXT;

CREATE INDEX IF NOT EXISTS idx_products_image_file_id
  ON public.products(image_file_id)
  WHERE image_file_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_product_variants_image_file_id
  ON public.product_variants(image_file_id)
  WHERE image_file_id IS NOT NULL;
