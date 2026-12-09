/** @fileoverview 三档桌面视口下核对房间切换、开机误差分组与关机版本来源。 */
import { expect, test, type Page } from '@playwright/test'
import { model, metrics, STAMP } from '../app/src/testing/modelFixtures'
import { version } from '../app/src/testing/modelingTemplateFixtures'
import { previewOrigin, useRouteFixtures } from './routes'

async function studioFixtures(page: Page): Promise<void> {
  const data = metrics()
  data.by_set['K12'] = { ...data.overall, mae: 4.8 }
  const training = model({ metrics: data })
  const shutdown = model({
    id: 'shutdown',
    name: '关机失标预测',
    prediction_mode: 'shutdown',
    status: 'not_requested',
    metrics: null,
    room: { id: 'r2', name: '包装间' },
  })
  const rooms = [training.room, shutdown.room].map((item) => ({
    ...item,
    workshop: training.workshop,
    ac_unit_count: 2,
    created_at: STAMP,
    updated_at: STAMP,
  }))
  const endpoints = new Map<string, unknown>([
    ['rooms', { items: rooms, total: rooms.length, page: 1, size: 200 }],
    ['ac-models', [training, shutdown]],
    ['ac-models/m1/workflow-bindings', []],
    [
      'modeling-runs/' + version.run_id,
      { id: version.run_id, row_count: 16, finished_at: version.created_at },
    ],
    [
      'ac-models/shutdown/workflow-bindings',
      [
        {
          kind: 'hvac_shutdown_loss',
          model_version_id: version.id,
          serial: null,
          assessment: { is_eligible: true },
        },
      ],
    ],
    [
      'modeling-model-versions/' + version.id,
      {
        ...version,
        name: '全停至首次失标',
        metrics: { r2: -0.32, rmse: 3, mae: 2 },
      },
    ],
  ])
  for (const [resource, data] of endpoints) {
    await page.route(
      (url) => url.pathname === '/api/v1/platform/' + resource,
      (route) =>
        route.fulfill({
          json: { code: 0, message: 'fixture', trace_id: 'assessment', data },
        }),
    )
  }
}

test('查看房间误差分组、空组合和关机训练版本', async ({ page }, info) => {
  const unexpected = await useRouteFixtures(
    page,
    info.project.name === '1080p' ? 'light' : 'dark-tech',
    true,
    ['ac:view'],
  )
  await studioFixtures(page)
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto(
    previewOrigin + '/ai/hvac/prediction-studio?room=r1&view=assessment',
  )
  const assessment = page.getByRole('region', { name: '房间训练评估' })
  const comparison = assessment.getByRole('button', {
    name: /^K11，平均绝对误差/,
  })
  await comparison.focus()
  await comparison.press('Enter')
  await expect(comparison).toHaveAttribute('aria-pressed', 'true')
  await expect(
    assessment.getByRole('row', { name: /^全部开机/ }),
  ).toContainText('110')
  const chooser = assessment.getByRole('combobox', { name: /评估组合/ })
  await chooser.click()
  await page.getByRole('option', { name: 'K11+K12', exact: true }).click()
  await expect(assessment.getByText('此组合尚无折外评估样本。')).toBeVisible()
  await chooser.click()
  await page.getByRole('option', { name: '全部组合', exact: true }).click()
  await expect(
    assessment.getByRole('row', { name: /^全部开机/ }),
  ).toContainText('16.81')
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: info.outputPath('startup-assessment.png') })
  await page.getByRole('button', { name: /包装间/ }).click()
  await expect(page).toHaveURL(/room=r2/)
  await expect(assessment.getByText('-0.32', { exact: true })).toBeVisible()
  await expect(
    assessment.getByText('9.00 分钟²', { exact: true }),
  ).toBeVisible()
  await expect(
    assessment.getByRole('link', { name: '查看本次训练记录' }),
  ).toHaveAttribute(
    'href',
    '/ai/modeling/pipelines/' +
      version.pipeline_id +
      '?run_id=' +
      version.run_id,
  )
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true)
  await page.screenshot({ path: info.outputPath('shutdown-assessment.png') })
  expect(errors).toEqual([])
  expect(unexpected).toEqual([])
})
