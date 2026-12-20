/** @fileoverview 新建单向预测时，只请求已选用途的输入并进入相应详情。 */
import { expect, type Page, type TestInfo } from '@playwright/test'
import { previewOrigin } from './routes'

/** 单向预测用途模式。 */
type Mode = 'startup' | 'shutdown'

/**
 * 等待字体就绪、校验无横向溢出并保存页面截图。
 * @param page 浏览器页面对象
 * @param info 测试运行信息
 * @param filename 输出截图文件名
 */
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

/**
 * 校验仅关机预测详情页的界面限制与试算结果。
 * @param page 浏览器页面对象
 * @param info 测试运行信息
 */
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

/**
 * 填写并提交新建单向预测模型表单。
 * @param page 浏览器页面对象
 * @param info 测试运行信息
 * @param mode 目标预测用途
 */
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

/**
 * 校验仅开机预测详情页的入口展示与请求覆盖。
 * @param page 浏览器页面对象
 * @param info 测试运行信息
 * @param room 目标房间标识
 * @param requests 已捕获的平台请求路径
 */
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

/**
 * 校验指定预测用途的新建提交与详情展示契约。
 * @param page 浏览器页面对象
 * @param info 测试运行信息
 * @param room 目标房间标识
 * @param mode 目标预测用途
 */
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
