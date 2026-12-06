/** @fileoverview OPC UA 合成节点目录与实际平台发布配置的浏览器交互。 */
import { expect } from '@playwright/test'
import type { Page, TestInfo } from '@playwright/test'
import type { OpcuaInstance, OpcuaNode } from '@dt/contracts'
import { previewOrigin } from './routes'

export async function verifyPublication(
  page: Page,
  info: TestInfo,
  instanceId: string,
  nodeId: string,
): Promise<void> {
  const when = '2026-12-05T00:00:00Z'
  const instance: OpcuaInstance = {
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
    created_at: when,
    updated_at: when,
  }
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
    created_at: when,
    updated_at: when,
  }
  const region: OpcuaNode = {
    ...loss,
    id: '80000000-0000-4000-8000-000000000099',
    identifier: 'Recommendation',
    node_id: 'ns=2;s=Recommendation',
    browse_name: '开机组合',
    data_type: 'string',
  }
  await page.route(
    `${previewOrigin}/api/v1/opcua/instances**`,
    async (route) => {
      const path = new URL(route.request().url()).pathname
      const items = path.endsWith('/nodes') ? [loss, region] : [instance]
      await route.fulfill({
        json: {
          code: 0,
          message: 'ok',
          trace_id: 'browser',
          data: [loss, region].find((node) =>
            path.endsWith('/nodes/' + node.id),
          ) ?? { page: 1, size: 100, total: items.length, items },
        },
      })
    },
  )
  const tab = page.getByRole('button', { name: '点位绑定', exact: true })
  const save = page.getByRole('button', { name: '保存绑定', exact: true })
  const publish = page.getByRole('button', { name: '立刻下发一次' })
  const pick = async (field: string, choice: RegExp) => {
    await page.getByRole('combobox', { name: field, exact: true }).click()
    await page.getByRole('option', { name: choice }).click()
  }
  const lossField = '全停至失标（分钟） 的点位'
  await tab.click()
  await pick('OPC UA 实例', /^验收实例/)
  await pick(lossField, /^失标分钟/)
  await expect(save).toBeEnabled()
  await save.click()
  await expect(save).toBeDisabled()
  await expect(publish).toBeEnabled()
  await page.reload()
  await tab.click()
  await expect(page.getByRole('combobox', { name: lossField })).toHaveText(
    /失标分钟/,
  )
  await expect(save).toBeDisabled()

  await pick('区域推荐 的点位', /^开机组合/)
  await expect(save).toBeEnabled()
  await expect(page.getByText(/绑齐之前不会自动下发/)).toBeVisible()
  await page.getByRole('button', { name: '评估', exact: true }).click()
  await tab.click()
  await expect(
    page.getByRole('combobox', { name: '区域推荐 的点位' }),
  ).toHaveText(/开机组合/)
  await pick('区域推荐 的点位', /^未绑定$/)
  await expect(save).toBeDisabled()
  await publish.click()
  await expect(page.getByText(/写进 1 个点位/)).toBeVisible()
  const receipt = page
    .locator('section')
    .filter({ has: page.getByText('这一次下发', { exact: true }) })
  await expect(
    receipt.getByText('全停至失标（分钟）', { exact: true }),
  ).toBeVisible()
  await page.screenshot({ path: info.outputPath('opcua-publication.png') })
  await pick(lossField, /^未绑定$/)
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
