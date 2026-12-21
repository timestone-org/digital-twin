/** @fileoverview 三档桌面检查默认图创建、冻结版本转房间配置及发布入口。 */
import { expect, test, type Page, type Route } from '@playwright/test'
import { STAMP, model } from '../app/src/testing/modelFixtures'
import {
  run,
  versionSummary,
} from '../app/src/testing/modelingTemplateFixtures'
import { previewOrigin, useRouteFixtures } from './routes'

const first = model({ half_life_days: 120, precomputed_batch_id: 'batch-one' })
const room = {
  ...first.room,
  workshop: first.workshop,
  ac_unit_count: 2,
  created_at: STAMP,
  updated_at: STAMP,
}
const pipeline = {
  id: run.pipeline_id,
  code: 'hvac.r1.preview',
  name: '注塑房 · 开机达标时间预测',
  node_count: 3,
  description: null,
  source_table_codes: [],
  created_by_name: null,
  created_at: STAMP,
  updated_at: STAMP,
}
const frozen = {
  ...run,
  published_version_id: versionSummary.id,
  graph: {
    nodes: [
      {
        operator: 'hvac_startup_source',
        config: { room_id: room.id, running_set: ['K11'] },
      },
      { operator: 'regression_model', config: { algorithm: 'random_forest' } },
    ],
  },
}
/**
 * 将条目数组包装为单页分页响应。
 * @param items 当前页数据项
 */
const pageOf = (items: unknown[]) => ({
  items,
  page: 1,
  size: 200,
  total: items.length,
})
/**
 * 注册房间工作流验收所需的合成接口并记录提交请求。
 * @param page 浏览器页面对象
 */
async function fixtures(page: Page) {
  const submitted: { method: string; resource: string; body: unknown }[] = []
  const endpoints = new Map<string, unknown>([
    ['rooms', pageOf([room])],
    ['ac-models', [first]],
    ['modeling-pipelines', pageOf([pipeline])],
    ['modeling-runs', { items: [frozen], next_cursor: null, has_more: false }],
    ['modeling-runs/' + run.id, frozen],
    ['modeling-pipelines/' + pipeline.id, { ...pipeline, graph: frozen.graph }],
    ['ac-models/m2', model({ ...first, id: 'm2' })],
    ['ac-models/m2/predictions', pageOf([])],
    ['rooms/r1/startup-batches', { items: [], coverage: [], current: null }],
    ['rooms/r1/shutdown-batches', { items: [], coverage: [], current: null }],
  ])
  await page.route('**/api/v1/platform/**', async (route: Route) => {
    const resource =
      new URL(route.request().url()).pathname.split('/platform/')[1] ?? ''
    if (resource === 'ac-models/m2/publication')
      return route.fulfill({
        status: 404,
        json: {
          code: 41625,
          message: '尚未绑定',
          data: null,
          trace_id: 'fixture',
        },
      })
    const method = route.request().method()
    let data = endpoints.get(resource)
    if (method === 'POST') {
      submitted.push({ method, resource, body: route.request().postDataJSON() })
      if (resource === 'modeling-pipelines') data = pipeline
      if (resource === 'modeling-pipelines/' + pipeline.id + ':run')
        data = frozen
      if (resource === 'ac-models') data = model({ ...first, id: 'm2' })
    }
    if (data === undefined) return route.fallback()
    await route.fulfill({
      json: { code: 0, message: 'fixture', data, trace_id: 'studio' },
    })
  })
  await page.route('**/api/v1/opcua/instances*', (route) =>
    route.fulfill({
      json: {
        code: 0,
        message: 'fixture',
        data: pageOf([{ id: 'fixture-server', name: '房间预测服务器' }]),
        trace_id: 'studio',
      },
    }),
  )
  return submitted
}

/** 验证选择房间模板并从冻结开机训练版本建立预测配置及发布入口。 */
test('选择房间模板并从冻结的开机训练版本建立预测配置', async ({
  page,
}, info) => {
  const unexpected = await useRouteFixtures(
    page,
    info.project.name === '1080p' ? 'light' : 'dark-tech',
    true,
    ['ac:view', 'ac:manage', 'modeling:publish', 'opcua:view'],
  )
  const submitted = await fixtures(page)
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto(previewOrigin + '/ai/hvac/prediction-studio?room=r1')
  await expect(page.getByRole('heading', { name: room.name })).toBeVisible()
  await page.getByRole('button', { name: '创建工作流', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('radio', { name: /开机达标/ })).toBeChecked()
  await dialog.getByRole('radio', { name: /关机失标/ }).check()
  await expect(dialog.getByRole('radio', { name: /关机失标/ })).toBeChecked()
  await dialog.getByRole('radio', { name: /开机达标/ }).check()
  await dialog.getByRole('button', { name: '调整训练参数' }).click()
  await expect(
    dialog.getByRole('combobox', { name: '开机事件批次' }),
  ).toBeVisible()
  await page.screenshot({ path: info.outputPath('workflow-create.png') })
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: '绑定工作流并训练' }).click()
  await expect(
    dialog.getByRole('button', { name: '绑定并训练', exact: true }),
  ).toBeEnabled()
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: '用于房间预测' }).click()
  await expect(
    dialog.getByRole('textbox', { name: '预测配置名称' }),
  ).toBeVisible()
  const keys: string[] = []
  await page.route('**/api/v1/platform/ac-models', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback()
    keys.push(route.request().headers()['idempotency-key'] ?? '')
    if (keys.length < 3)
      return route.fulfill({
        status: 503,
        json: {
          code: 45000,
          message: '服务暂时不可用',
          data: null,
          trace_id: 'fixture',
        },
      })
    return route.fallback()
  })
  const useVersion = dialog.getByRole('button', {
    name: '采用此版本',
    exact: true,
  })
  await useVersion.click()
  await expect(dialog.getByRole('alert')).toContainText('服务暂时不可用')
  await useVersion.click()
  await expect.poll(() => keys.length).toBe(2)
  await expect(useVersion).toBeEnabled()
  await dialog
    .getByRole('textbox', { name: '预测配置名称' })
    .fill('注塑房 · 早班达标方案')
  await dialog.getByRole('button', { name: '采用此版本', exact: true }).click()
  expect(keys[0]).toBeTruthy()
  expect(keys[0]).toBe(keys[1])
  expect(keys[2]).not.toBe(keys[1])
  await expect(page).toHaveURL(/hvac\/models\/m2\?from=studio&tab=publication/)
  await expect
    .poll(() => submitted.find((item) => item.resource === 'ac-models')?.body)
    .toMatchObject({
      room_id: 'r1',
      prediction_mode: 'startup',
      startup_workflow_version_id: versionSummary.id,
      serving_sets: [['K11']],
    })
  await page.getByRole('combobox', { name: 'OPC UA 实例' }).click()
  await page.getByRole('option', { name: /房间预测服务器/ }).click()
  await expect(page.getByText('区域推荐', { exact: true })).toBeVisible()
  await page.screenshot({ path: info.outputPath('publication.png') })
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true)
  expect(errors).toEqual([])
  expect(unexpected).toEqual([])
})

/** 验证创建关机工作流时训练提交失败仍可查看已保存的工作流。 */
test('从房间直接创建关机工作流，训练提交失败仍可查看已保存的工作流', async ({
  page,
}) => {
  await useRouteFixtures(page, 'light', true, [
    'ac:view',
    'ac:manage',
    'modeling:publish',
  ])
  const requests = await fixtures(page)
  await page.route('**/modeling-pipelines/*:run', (route) =>
    route.fulfill({
      status: 503,
      json: {
        code: 45000,
        message: '训练队列暂时不可用',
        data: null,
        trace_id: 'fixture',
      },
    }),
  )
  await page.goto(previewOrigin + '/ai/hvac/prediction-studio?room=r1')
  await page.getByRole('button', { name: '创建工作流', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('radio', { name: /关机失标/ }).check()
  await dialog.getByRole('button', { name: '创建并绑定' }).click()
  await expect(
    dialog.getByRole('button', { name: '绑定并训练', exact: true }),
  ).toBeVisible()
  expect(
    requests.filter((item) => item.resource === 'modeling-pipelines'),
  ).toHaveLength(1)
  expect(
    requests.find((item) => item.resource === 'modeling-pipelines')?.body,
  ).toMatchObject({
    name: '注塑房 · 关机失标时间预测',
    graph: {
      nodes: expect.arrayContaining([
        expect.objectContaining({
          operator: 'hvac_shutdown_source',
          config: expect.objectContaining({
            room_id: 'r1',
            target: 'loss_minutes',
          }),
        }),
      ]),
    },
  })
})

/** 验证空调只读账号可查看无配置房间且不会请求建模数据。 */
test('空调只读账号能查看无配置房间且不会请求建模数据', async ({ page }) => {
  await useRouteFixtures(page, 'light', true, ['ac:view'], [])
  const calls: string[] = []
  await page.route('**/api/v1/platform/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    calls.push(path)
    const data = path.endsWith('/rooms') ? pageOf([room]) : []
    await route.fulfill({
      json: { code: 0, message: 'ok', trace_id: 'viewer', data },
    })
  })
  await page.goto(previewOrigin + '/ai/hvac/prediction-studio')
  await expect(
    page.getByRole('button', { name: '模型评估', exact: true }),
  ).toBeVisible()
  await expect(page.getByRole('button', { name: '创建工作流' })).toHaveCount(0)
  expect(calls.some((path) => path.includes('modeling'))).toBe(false)
  await page.getByRole('button', { name: '推荐与发布', exact: true }).click()
  await expect(page.getByText(/该房间尚无预测配置/)).toBeVisible()
})
/** 验证已分配机组且无历史配置的房间可直接创建模板工作流。 */
test('房间已分配机组并且没有历史配置时可直接创建模板工作流', async ({
  page,
}) => {
  await useRouteFixtures(page, 'light', true, [
    'ac:view',
    'ac:manage',
    'modeling:publish',
  ])
  await fixtures(page)
  await page.route('**/api/v1/platform/ac-models', (route) =>
    route.fulfill({
      json: { code: 0, message: 'ok', trace_id: 'new-room', data: [] },
    }),
  )
  await page.goto(previewOrigin + '/ai/hvac/prediction-studio')
  await page.getByRole('button', { name: '创建工作流', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('radio', { name: /开机达标/ })).toBeChecked()
  await expect(dialog.getByRole('button', { name: '创建并绑定' })).toBeEnabled()
  await expect(
    dialog.getByRole('combobox', { name: '服务组合与样本半衰期' }),
  ).toHaveCount(0)
})

/** 验证从已绑定房间的工作流创建配置并进入训练评估。 */
test('从已绑定房间的工作流创建配置并进入训练评估', async ({ page }) => {
  await useRouteFixtures(page, 'light', true, [
    'ac:view',
    'ac:manage',
    'modeling:publish',
  ])
  const requests = await fixtures(page)
  await page.goto(previewOrigin + '/ai/hvac/prediction-studio?room=r1')
  await page.getByRole('button', { name: '绑定工作流并训练' }).click()
  const dialog = page.getByRole('dialog')
  await dialog
    .getByRole('textbox', { name: '预测配置名称' })
    .fill('房间工作流验收')
  await dialog.getByRole('button', { name: '绑定并训练', exact: true }).click()
  await expect
    .poll(() => requests.find((r) => r.resource === 'ac-models')?.body)
    .toMatchObject({
      name: '房间工作流验收',
      room_id: 'r1',
      training_pipeline_id: pipeline.id,
      prediction_mode: 'startup',
      serving_sets: [['K11']],
    })
  await expect(page).toHaveURL(/view=assessment/)
  await expect(page).toHaveURL(/model=m2/)
})
