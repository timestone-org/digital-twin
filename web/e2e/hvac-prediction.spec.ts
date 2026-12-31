/** @fileoverview 从真实模型详情路由回放全停失标、开机排程及工作流绑定。 */
import { expect, test, type Page, type TestInfo } from '@playwright/test'
import { verifyModeCreation } from './hvac-mode-creation'
import { verifyPublication } from './hvac-publication'
import { previewOrigin, useRouteFixtures } from './routes'

/**
 * 读取必填环境变量，缺失时抛出错误。
 * @param name 环境变量名称
 */
function required(name: string): string {
  const value = process.env[name]
  if (!value)
    throw new Error(`请通过 hvac_browser.py 启动隔离验收，缺少 ${name}`)
  return value
}
/**
 * 配置测试页面并将平台接口请求代理至隔离后端。
 * @param page 浏览器页面对象
 * @param info 测试运行信息
 */
async function platformPage(page: Page, info: TestInfo) {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  const unexpected = await useRouteFixtures(
    page,
    info.project.name === '1080p' ? 'light' : 'dark-tech',
    true,
    ['ac:view', 'ac:manage', 'modeling:publish'],
  )
  const backend = required('HVAC_BROWSER_BACKEND')
  await page.route(`${previewOrigin}/api/v1/platform/**`, async (route) => {
    const url = new URL(route.request().url())
    const response = await route.fetch({
      url: backend + url.pathname + url.search,
    })
    await route.fulfill({ response })
  })
  return { errors, unexpected }
}

for (const mode of ['shutdown', 'startup'] as const) {
  /** 验证从新建入口创建仅关机或仅开机预测配置。 */
  test(`从新建入口设置${mode === 'shutdown' ? '仅关机' : '仅开机'}预测`, async ({
    page,
  }, info) => {
    const { errors, unexpected } = await platformPage(page, info)
    const room = required(
      mode === 'shutdown'
        ? 'HVAC_BROWSER_SHUTDOWN_ROOM'
        : 'HVAC_BROWSER_STARTUP_ROOM',
    )
    await verifyModeCreation(page, info, room, mode)
    expect(errors).toEqual([])
    expect(unexpected).toEqual([])
  })
}

/** 验证房间工况试算开机时刻、全停失标时长及发布绑定流程。 */
test('从房间工况试算开机时刻与全停失标时长', async ({ page }, info) => {
  const { errors, unexpected } = await platformPage(page, info)
  const modelId = required('HVAC_BROWSER_MODEL_ID')
  await page.goto(`${previewOrigin}/ai/hvac/models/${modelId}`)
  await page.getByRole('button', { name: '关机失标', exact: true }).click()
  const panel = page.getByRole('region', { name: '全停至首次失标预测' })
  const choices = panel.getByRole('checkbox', { name: /^K1[12]/ })
  await expect(choices).toHaveCount(2)
  for (const item of await choices.all()) {
    await item.press('Space')
    await expect(item).toBeChecked()
  }
  await panel.getByRole('button', { name: '预测失标时间' }).click()
  await expect(panel.getByText('4.0 分钟', { exact: true })).toBeVisible()
  await expect(panel.getByText(/已观测的同组合失标样本 3 条/)).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true)
  await page.screenshot({ path: info.outputPath('shutdown-loss.png') })
  const replay = required('HVAC_BROWSER_REPLAY')
  const local = await page.evaluate((iso) => {
    const at = new Date(iso)
    return new Date(at.getTime() - at.getTimezoneOffset() * 60_000)
      .toISOString()
      .slice(0, 16)
  }, replay)
  await panel.getByLabel('关机时刻', { exact: true }).fill(local)
  await panel.getByRole('button', { name: '预测失标时间' }).click()
  await expect(panel.getByText('4.0 分钟', { exact: true })).toBeVisible()
  await choices.first().press('Space')
  await panel.getByRole('button', { name: '预测失标时间' }).click()
  await expect(
    panel.getByText(/无法核对关机前的房间读数或运行组合/),
  ).toBeVisible()

  await page.getByRole('button', { name: '开机组合推荐' }).click()
  const dialog = page.getByRole('dialog')
  const target = await page.evaluate(() => {
    const tomorrow = new Date()
    tomorrow.setDate(tomorrow.getDate() + 1)
    return (
      [
        tomorrow.getFullYear(),
        String(tomorrow.getMonth() + 1).padStart(2, '0'),
        String(tomorrow.getDate()).padStart(2, '0'),
      ].join('-') + 'T08:00'
    )
  })
  await dialog.getByRole('checkbox', { name: '手动微调读数' }).press('Space')
  const temperatures = dialog.getByRole('spinbutton', { name: '房间温度' })
  await expect(temperatures).toHaveCount(2)
  for (const field of await temperatures.all()) {
    await field.fill('29')
    await field.press('Tab')
  }
  await dialog.getByRole('button', { name: '按调整后条件重算' }).click()
  await dialog.getByLabel('目标达标时刻').fill(target)
  await expect(dialog.getByText('预计开机（P50）')).toBeVisible()
  await expect(dialog.getByText('保守开机（P90）')).toBeVisible()
  const schedule = dialog.locator('dl').filter({ hasText: '预计开机（P50）' })
  const planned = await schedule.locator('dd').allTextContents()
  expect(planned).toHaveLength(2)
  expect((planned[0] ?? '') < target.replace('T', ' ')).toBe(true)
  expect((planned[1] ?? '') <= (planned[0] ?? '')).toBe(true)
  await page.screenshot({ path: info.outputPath('startup-schedule.png') })
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: '工作流绑定' }).click()
  await expect(
    page.getByRole('link', { name: '打开空调预测工作流' }),
  ).toHaveAttribute('href', '/ai/modeling/pipelines?folder=hvac')
  await expect(
    page.getByText('尚无工作流绑定。', { exact: true }),
  ).toBeVisible()
  await verifyPublication(
    page,
    info,
    required('HVAC_BROWSER_OPCUA_INSTANCE'),
    required('HVAC_BROWSER_OPCUA_NODE'),
  )
  expect(errors).toEqual([])
  expect(unexpected).toEqual([])
})

/** 验证创建模型时绑定房间工作流后详情页展示本次运行与冻结版本。 */
test('创建时选择房间工作流，详情展示该次运行与冻结版本', async ({
  page,
}, info) => {
  const { errors } = await platformPage(page, info)
  await page.goto(
    `${previewOrigin}/ai/hvac/models?room=${required('HVAC_BROWSER_STARTUP_ROOM')}`,
  )
  await page.getByRole('button', { name: '新建模型' }).click()
  const dialog = page.getByRole('dialog', { name: '新建模型' })
  await dialog
    .getByRole('group', { name: '预测用途' })
    .getByRole('button', { name: '仅开机', exact: true })
    .click()
  await dialog.getByLabel('模型名称').fill(`工作流验收 · ${info.project.name}`)
  await dialog
    .getByRole('checkbox', { name: /可用 .* 条/ })
    .first()
    .press('Space')
  await dialog.getByRole('combobox', { name: '训练工作流' }).click()
  await page
    .getByRole('option', {
      name: required('HVAC_BROWSER_TRAIN_PIPELINE'),
      exact: true,
    })
    .click()
  await page.screenshot({ path: info.outputPath('workflow-create.png') })
  await dialog.getByRole('button', { name: '建模并训练' }).click()
  await expect(
    page.getByRole('heading', { name: '工作流训练结果' }),
  ).toBeVisible()
  await expect(page.getByText('均方误差 MSE', { exact: true })).toBeVisible()
  await expect(page.getByText('历史开机折外评估')).toHaveCount(0)
  await page.screenshot({ path: info.outputPath('workflow-assessment.png') })
  await page.getByRole('button', { name: '查看本次训练结果' }).click()
  await expect(
    page.getByRole('dialog').getByText('训练记录 ID', { exact: true }),
  ).toBeVisible()
  await expect(
    page.getByRole('dialog').getByText('本次评估关键指标', { exact: true }),
  ).toBeVisible()
  await page.screenshot({ path: info.outputPath('workflow-run.png') })
  expect(errors).toEqual([])
})
