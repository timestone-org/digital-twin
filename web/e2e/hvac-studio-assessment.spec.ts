/** @fileoverview 三档桌面视口下核对房间切换、开机测试样本与关机版本来源。 */
import { expect, test, type Page } from '@playwright/test'
import { model, metrics, STAMP } from '../app/src/testing/modelFixtures'
import { run, version } from '../app/src/testing/modelingTemplateFixtures'
import { previewOrigin, useRouteFixtures } from './routes'

/**
 * 注册房间训练评估验收所需的平台合成接口。
 * @param page 浏览器页面对象
 */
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
    [
      'ac-models/m1/workflow-bindings',
      [
        {
          kind: 'hvac_startup',
          model_version_id: 'current',
          serial: null,
          assessment: { is_eligible: true },
        },
      ],
    ],
    [
      'modeling-model-versions/current',
      {
        ...version,
        id: 'current',
        run_id: 'active',
        version: 3,
        metrics: { mae: 3.16437, r2: 0.1281, rmse: 4.16597 },
      },
    ],
    ['modeling-runs/active', { ...run, id: 'active', row_count: 2242 }],
    [
      'modeling-runs/active/nodes/split',
      {
        preview: {
          train: { shape: { rows: 128 } },
          test: { shape: { rows: 13 } },
        },
      },
    ],
    [
      'modeling-runs/active/nodes/evaluation',
      {
        preview: {
          metrics: {
            kind: 'metrics',
            task: 'regression',
            evaluation_sample_rows: 13,
            pairs_truncated: false,
            pairs: [
              [0, 0],
              [4, 5.2],
              [8, 6.8],
              [12, 13.5],
              [16, 14.9],
              [20, 21.8],
              [24, 22.1],
              [28, 30.4],
              [32, 29.6],
              [36, 35.1],
              [40, 42.3],
              [45, 41.2],
              [50, 48.5],
            ],
            residual_bins: [
              [-3, -1.5, 2],
              [-1.5, 0, 3],
              [0, 1.5, 4],
              [1.5, 3, 3],
              [3, 4.5, 1],
            ],
            metrics: {
              mae: 3.16437,
              r2: 0.1281,
              rmse: 4.16597,
              residual_mean: 0.35,
              residual_std: 2.05,
            },
          },
        },
      },
    ],
    [
      'rooms/r1/startup-prediction-summary',
      {
        total_episodes: 0,
        predicted_episodes: 0,
        missing_predictions: 0,
        overall: {
          sample_count: 0,
          mae: null,
          rmse: null,
          bias: null,
          zero_count: 0,
          zero_mae: null,
          waiting_count: 0,
          waiting_mae: null,
        },
        recorded: {
          sample_count: 0,
          mae: null,
          rmse: null,
          bias: null,
          zero_count: 0,
          zero_mae: null,
          waiting_count: 0,
          waiting_mae: null,
        },
        backfilled: {
          sample_count: 0,
          mae: null,
          rmse: null,
          bias: null,
          zero_count: 0,
          zero_mae: null,
          waiting_count: 0,
          waiting_mae: null,
        },
        versions: [],
        points: [],
        is_points_truncated: false,
        latest_backfill: null,
      },
    ],
    ['rooms/r1/startup-episodes', { items: [], next: null, has_more: false }],
    ['rooms/r1/startup-prediction-backfills', { items: [] }],
    [
      'modeling-runs/' + version.run_id,
      {
        ...run,
        id: version.run_id,
        nodes: [],
        row_count: 16,
        finished_at: version.created_at,
      },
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

/** 验证按当前工作流展示开机测试误差、样本划分与关机版本来源。 */
test('按当前工作流展示测试误差、样本划分和关机版本', async ({ page }, info) => {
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
  await expect(assessment.getByText('128 次', { exact: true })).toBeVisible()
  await expect(assessment.getByText('13 次', { exact: true })).toBeVisible()
  await expect(assessment.getByText('0.128', { exact: true })).toHaveCount(1)
  await expect(
    assessment.getByText('17.36 分钟²', { exact: true }),
  ).toBeVisible()
  await expect(assessment.getByText(/其中 1 次开机即达标/)).toBeVisible()
  await expect(assessment).not.toContainText('折外')
  await expect(assessment).not.toContainText('2242')
  const detail = assessment.getByText('评估明细', { exact: true })
  await detail.press('Enter')
  await expect(assessment.getByText('0.128', { exact: true })).toBeHidden()
  await detail.press('Enter')
  await expect(assessment.getByText('0.128', { exact: true })).toBeVisible()
  await expect(
    assessment.getByText('回归诊断图', { exact: true }),
  ).toBeVisible()
  await expect(assessment.locator('.dt-ml-regress__lead svg')).toHaveCount(1)
  await expect(assessment.locator('.dt-ml-regress__aux svg')).toHaveCount(2)
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true)
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({
    path: info.outputPath('startup-assessment.png'),
    fullPage: true,
  })
  await page.getByRole('button', { name: /包装间/ }).click()
  await expect(page).toHaveURL(/room=r2/)
  await expect(assessment.getByText('-0.320', { exact: true })).toBeVisible()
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
