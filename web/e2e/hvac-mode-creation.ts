/** @fileoverview 新建单向预测时，只请求已选用途的输入并进入相应详情。 */
import { expect, type Page, type TestInfo } from '@playwright/test'
import { previewOrigin } from './routes'

type Mode = 'startup' | 'shutdown'

async function screenshot(page: Page, info: TestInfo, filename: string) {
  await page.evaluate(() => document.fonts.ready)
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true)
  await page.screenshot({
    path: info.outputPath(filename),
    animations: 'disabled',
  })
}

async function verifyShutdown(page: Page, info: TestInfo): Promise<void> {
  await expect(page.getByText('无需开机训练', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '开机组合推荐' })).toHaveCount(
    0,
  )
  await expect(page.getByRole('button', { name: '自动重训' })).toHaveCount(0)
  const trial = page.getByRole('region', { name: '全停至首次失标预测' })
  const units = trial.getByRole('checkbox', { name: /^K1[12]/ })
  await expect(units).toHaveCount(2)
  for (const unit of await units.all()) {
    await unit.press('Space')
    await expect(unit).toBeChecked()
  }
  await trial.getByRole('button', { name: '预测失标时间' }).click()
  await expect(trial.getByText('4.0 分钟', { exact: true })).toBeVisible()
  await expect(trial.getByText(/已观测的同组合失标样本 3 条/)).toBeVisible()
  await screenshot(page, info, 'shutdown-only-trial.png')
}

async function submitModeForm(
  page: Page,
  info: TestInfo,
  mode: Mode,
): Promise<void> {
  await page.getByRole('button', { name: '新建模型' }).click()
  const dialog = page.getByRole('dialog', { name: '新建模型' })
  const shutdown = mode === 'shutdown'
  const modeLabel = shutdown ? '仅关机' : '仅开机'
  await dialog
    .getByRole('group', { name: '预测用途' })
    .getByRole('button', { name: modeLabel, exact: true })
    .click()
  await dialog
    .getByLabel('模型名称')
    .fill(`${modeLabel} · ${info.project.name}`)
  if (!shutdown)
    await dialog
      .getByRole('checkbox', { name: /可用 .* 条/ })
      .first()
      .press('Space')
  const submit = dialog.getByRole('button', {
    name: shutdown ? '创建模型' : '建模并训练',
    exact: true,
  })
  await expect(submit).toBeEnabled()
  await expect(submit).toBeInViewport()
  await screenshot(page, info, `${mode}-only-create.png`)
  const responsePromise = page.waitForResponse(
    (r) =>
      new URL(r.url()).pathname === '/api/v1/platform/ac-models' &&
      r.request().method() === 'POST',
  )
  await submit.click()
  const response = await responsePromise
  expect(response.status()).toBe(shutdown ? 201 : 202)
  expect(await response.json()).toMatchObject({
    data: {
      prediction_mode: mode,
      status: shutdown ? 'not_requested' : 'queued',
      trained_at: null,
    },
  })
  await expect(page).toHaveURL(/\/hvac\/models\/[0-9a-f-]+$/)
  await expect(page.locator('[role="dialog"]')).toHaveCount(0)
}

async function verifyStartup(
  page: Page,
  info: TestInfo,
  room: string,
  requests: readonly string[],
): Promise<void> {
  await expect(page.getByRole('button', { name: '开机组合推荐' })).toBeVisible()
  await expect(
    page.getByRole('button', { name: '关机失标', exact: true }),
  ).toHaveCount(0)
  await expect(
    page.getByRole('button', { name: '提前关机', exact: true }),
  ).toHaveCount(0)
  expect(requests).toContain(`/api/v1/platform/rooms/${room}/startup-batches`)
  await screenshot(page, info, 'startup-only-detail.png')
}

export async function verifyModeCreation(
  page: Page,
  info: TestInfo,
  room: string,
  mode: Mode,
): Promise<void> {
  const requests: string[] = []
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname
    if (path.startsWith('/api/v1/platform/')) requests.push(path)
  })
  await page.goto(`${previewOrigin}/ai/hvac/models?room=${room}`)
  await submitModeForm(page, info, mode)
  if (mode === 'shutdown') {
    await verifyShutdown(page, info)
    expect(
      requests.filter(
        (path) =>
          path.endsWith('/startup-batches') || path.endsWith('/predictions'),
      ),
    ).toEqual([])
    return
  }
  await verifyStartup(page, info, room, requests)
}
