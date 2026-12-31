/** @fileoverview OPC UA 合成节点目录与实际平台发布配置的浏览器交互。 */
import { expect } from '@playwright/test'
import type { Page, TestInfo } from '@playwright/test'
import type { OpcuaInstance, OpcuaNode } from '@dt/contracts'
import { previewOrigin } from './routes'

const FIXED_WHEN = '2026-12-05T00:00:00Z' // 合成夹具固定时间戳
const LOSS_FIELD = '全停至失标（分钟） 的点位' // 失标时长点位选择框名称

/**
 * 构造用于验收的 OPC UA 实例数据。
 * @param instanceId 实例标识
 */
function buildInstance(instanceId: string): OpcuaInstance {
  return {
    id: instanceId,
    name: '验收实例',
    description: null,
    endpoint_path: '/test',
    endpoint_url: 'opc.tcp://127.0.0.1:4840/test',
    port: 4840,
    namespace_uri: 'urn:test',
    security_policies: ['NoSecurity'],
    is_anonymous_allowed: true,
    is_autostart: false,
    desired_state: 'running',
    is_running: true,
    has_pending_restart: false,
    pending_fields: [],
    certificate: { fingerprint: null, subject: null, expires_at: null },
    node_count: 2,
    session_count: 0,
    created_at: FIXED_WHEN,
    updated_at: FIXED_WHEN,
  }
}

/**
 * 构造用于验收的 OPC UA 变量节点列表。
 * @param instanceId 所属实例标识
 * @param nodeId 失标时长节点标识
 */
function buildNodes(instanceId: string, nodeId: string): OpcuaNode[] {
  const loss: OpcuaNode = {
    id: nodeId,
    instance_id: instanceId,
    parent_id: null,
    node_class: 'variable',
    identifier: 'LossMinutes',
    identifier_kind: 'string',
    node_id: 'ns=2;s=LossMinutes',
    browse_name: '失标分钟',
    data_type: 'double',
    value_rank: -1,
    array_dimensions: null,
    access_level: 3,
    initial_value: null,
    description: null,
    created_at: FIXED_WHEN,
    updated_at: FIXED_WHEN,
  }
  const region: OpcuaNode = {
    ...loss,
    id: '80000000-0000-4000-8000-000000000099',
    identifier: 'Recommendation',
    node_id: 'ns=2;s=Recommendation',
    browse_name: '开机组合',
    data_type: 'string',
  }
  return [loss, region]
}

/**
 * 拦截 OPC UA 目录接口并返回合成实例与节点。
 * @param page 浏览器页面对象
 * @param instanceId 实例标识
 * @param nodeId 节点标识
 */
async function stubOpcuaCatalog(
  page: Page,
  instanceId: string,
  nodeId: string,
): Promise<void> {
  const instance = buildInstance(instanceId)
  const nodes = buildNodes(instanceId, nodeId)
  await page.route(
    `${previewOrigin}/api/v1/opcua/instances**`,
    async (route) => {
      const path = new URL(route.request().url()).pathname
      const items = path.endsWith('/nodes') ? nodes : [instance]
      await route.fulfill({
        json: {
          code: 0,
          message: 'ok',
          trace_id: 'browser',
          data: nodes.find((node) => path.endsWith('/nodes/' + node.id)) ?? {
            page: 1,
            size: 100,
            total: items.length,
            items,
          },
        },
      })
    },
  )
}

/**
 * 在指定下拉框中选择匹配名称的选项。
 * @param page 浏览器页面对象
 * @param field 下拉框可访问名称
 * @param choice 目标选项匹配正则
 */
async function pickOption(
  page: Page,
  field: string,
  choice: RegExp,
): Promise<void> {
  await page.getByRole('combobox', { name: field, exact: true }).click()
  await page.getByRole('option', { name: choice }).click()
}

/**
 * 校验点位绑定保存及刷新页面后的持久化状态。
 * @param page 浏览器页面对象
 */
async function verifyBindingPersistence(page: Page): Promise<void> {
  const tab = page.getByRole('button', { name: '点位绑定', exact: true })
  const save = page.getByRole('button', { name: '保存绑定', exact: true })
  const publish = page.getByRole('button', { name: '立刻下发一次' })
  await tab.click()
  await pickOption(page, 'OPC UA 实例', /^验收实例/)
  await pickOption(page, LOSS_FIELD, /^失标分钟/)
  await expect(save).toBeEnabled()
  await save.click()
  await expect(save).toBeDisabled()
  await expect(publish).toBeEnabled()
  await page.reload()
  await tab.click()
  await expect(page.getByRole('combobox', { name: LOSS_FIELD })).toHaveText(
    /失标分钟/,
  )
  await expect(save).toBeDisabled()
}

/**
 * 校验点位草稿保留、手动下发及解绑流程。
 * @param page 浏览器页面对象
 * @param info 测试运行信息
 */
async function verifyPublishAndUnbind(
  page: Page,
  info: TestInfo,
): Promise<void> {
  const tab = page.getByRole('button', { name: '点位绑定', exact: true })
  const save = page.getByRole('button', { name: '保存绑定', exact: true })
  const publish = page.getByRole('button', { name: '立刻下发一次' })
  await pickOption(page, '区域推荐 的点位', /^开机组合/)
  await expect(save).toBeEnabled()
  await expect(page.getByText(/绑齐之前不会自动下发/)).toBeVisible()
  await page.getByRole('button', { name: '评估', exact: true }).click()
  await tab.click()
  await expect(
    page.getByRole('combobox', { name: '区域推荐 的点位' }),
  ).toHaveText(/开机组合/)
  await pickOption(page, '区域推荐 的点位', /^未绑定$/)
  await expect(save).toBeDisabled()
  await publish.click()
  await expect(page.getByText(/写进 1 个点位/)).toBeVisible()
  const receipt = page
    .locator('section')
    .filter({ has: page.getByText('本次下发', { exact: true }) })
  await expect(
    receipt.getByText('全停至失标（分钟）', { exact: true }),
  ).toBeVisible()
  await page.screenshot({ path: info.outputPath('opcua-publication.png') })
  await pickOption(page, LOSS_FIELD, /^未绑定$/)
  await save.click()
  await expect(save).toBeDisabled()
  await expect(publish).toBeDisabled()
  await page.getByRole('button', { name: '解绑', exact: true }).click()
  await page
    .getByRole('dialog')
    .getByRole('button', { name: '解绑', exact: true })
    .click()
  await expect(page.getByRole('combobox', { name: 'OPC UA 实例' })).toHaveText(
    /选择一台服务器/,
  )
}

/**
 * 执行完整的点位绑定、发布下发与解绑浏览器验收。
 * @param page 浏览器页面对象
 * @param info 测试运行信息
 * @param instanceId OPC UA 实例标识
 * @param nodeId 失标时长节点标识
 */
export async function verifyPublication(
  page: Page,
  info: TestInfo,
  instanceId: string,
  nodeId: string,
): Promise<void> {
  await stubOpcuaCatalog(page, instanceId, nodeId)
  await verifyBindingPersistence(page)
  await verifyPublishAndUnbind(page, info)
}
