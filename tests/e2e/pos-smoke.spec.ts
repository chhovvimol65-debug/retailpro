import { expect, test } from '@playwright/test';

const E2E_BASE_URL = process.env.E2E_BASE_URL?.trim();
const E2E_USERNAME = process.env.E2E_USERNAME?.trim();
const E2E_PASSWORD = process.env.E2E_PASSWORD?.trim();

test.describe('RetailPro POS Checkout Smoke Test (Optional / CI-Only)', () => {
  test.skip(
    !E2E_BASE_URL || !E2E_USERNAME || !E2E_PASSWORD,
    'Skipped unless E2E_BASE_URL, E2E_USERNAME, and E2E_PASSWORD are configured against a live staging environment.',
  );

  test('login -> open cash session -> sell one item -> see receipt', async ({ page }) => {
    await page.goto(E2E_BASE_URL!);

    // 1. Login via username & password
    await page.getByLabel(/username/i).fill(E2E_USERNAME!);
    await page.getByLabel(/password/i).fill(E2E_PASSWORD!);
    await page.getByRole('button', { name: /sign in|ចូលប្រព័ន្ធ/i }).click();

    // 2. Navigate to POS Terminal
    await page.getByRole('button', { name: /POS/i }).first().click();

    // 3. Open Cash Session if none is currently selected
    const openBtn = page.getByRole('button', { name: /open|បើកវគ្គ/i }).first();
    if (await openBtn.isVisible()) {
      await openBtn.click();
      const confirmOpen = page.getByRole('button', { name: /open session|បើកវគ្គសាច់ប្រាក់/i });
      if (await confirmOpen.isVisible()) {
        await confirmOpen.click();
      }
    }

    // 4. Add first available product/variant to cart and open payment modal
    await page.locator('[data-testid="pos-product-card"], button:has-text("Add")').first().click();
    await page.getByRole('button', { name: /checkout|pay|ទូទាត់/i }).first().click();

    // 5. Confirm sale and verify receipt preview dialog appears
    await page.getByRole('button', { name: /complete sale|បញ្ជាក់ការលក់/i }).click();
    await expect(page.getByText(/INV-|Invoice|វិក្កយបត្រ/i).first()).toBeVisible({ timeout: 15_000 });
  });
});
