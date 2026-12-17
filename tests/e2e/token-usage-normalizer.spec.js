import { expect, test } from '@playwright/test';

function collectPageErrors(page) {
  const errors = [];

  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  page.on('pageerror', (error) => errors.push(error.message));

  return errors;
}

test.beforeEach(async ({ context }) => {
  await context.addInitScript(() => localStorage.clear());
  await context.route(/^https:\/\//, (route) =>
    route.fulfill({ status: 204, contentType: 'text/plain', body: '' })
  );
});

test('Token 用量口径核对台支持三类协议核对、缺项待核确认与互斥拒绝', async ({ page }) => {
  const errors = collectPageErrors(page);

  await page.goto('/tools/ai/token-usage-normalizer.html');

  await expect(page.getByRole('heading', { name: 'Token 用量口径核对台' })).toBeVisible();
  await expect(page.locator('#statusBadge')).toHaveText('口径已核对');
  await expect(page.locator('#kpiTotalInput')).toHaveText('9,036');
  await expect(page.locator('#kpiOrdinaryInput')).toHaveText('76');
  await expect(page.locator('#kpiCacheRead')).toHaveText('8,960');
  await expect(page.locator('#kpiCacheWrite')).toHaveText('0');
  await expect(page.locator('#kpiOutput')).toHaveText('120');
  await expect(page.locator('#kpiCacheRate')).toHaveText('99.16%');
  await expect(page.locator('#copyJsonBtn')).toBeEnabled();

  // 切换 Chat 样例：默认缺 cache_write_tokens 标待核，确认补零后得出 76 与 zeroAssumptions
  await page.getByRole('button', { name: 'Chat 样例（缺写缓存）' }).click();
  await expect(page.locator('#statusBox')).toHaveAttribute('data-state', 'pending_review');
  await expect(page.locator('#statusMessage')).toContainText('cache_write_tokens');
  await expect(page.locator('#copyJsonBtn')).toBeDisabled();

  await page.locator('#assumeZeroCheck').check();
  await expect(page.locator('#statusBox')).toHaveAttribute('data-state', 'verified');
  await expect(page.locator('#kpiOrdinaryInput')).toHaveText('76');
  await expect(page.locator('#kpiCacheRate')).toHaveText('99.16%');
  await expect(page.locator('#assumptionsBox')).toContainText(
    'prompt_tokens_details.cache_write_tokens'
  );
  await expect(page.locator('#copyJsonBtn')).toBeEnabled();

  // 切换 Anthropic 样例：76 + 8960 + 0 = 9,036
  await page.getByRole('button', { name: 'Anthropic 样例' }).click();
  await expect(page.locator('#statusBox')).toHaveAttribute('data-state', 'verified');
  await expect(page.locator('#kpiTotalInput')).toHaveText('9,036');
  await expect(page.locator('#kpiOrdinaryInput')).toHaveText('76');
  await expect(page.locator('#kpiCacheRate')).toHaveText('99.16%');

  // 输入含 billing_usage 的响应：拒绝并标待核
  await page
    .locator('#usageInput')
    .fill(JSON.stringify({ usage: { input_tokens: 10, output_tokens: 2 }, billing_usage: {} }));
  await expect(page.locator('#statusBox')).toHaveAttribute('data-state', 'pending_review');
  await expect(page.locator('#statusMessage')).toContainText('billing_usage');

  expect(errors).toEqual([]);
});

test('Token 用量口径核对台在窄屏移动端无横向溢出', async ({ page }) => {
  const errors = collectPageErrors(page);

  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/tools/ai/token-usage-normalizer.html');

  const widths = await page.evaluate(() => ({
    client: document.documentElement.clientWidth,
    scroll: document.documentElement.scrollWidth
  }));

  expect(widths.scroll).toBe(widths.client);
  expect(errors).toEqual([]);
});
