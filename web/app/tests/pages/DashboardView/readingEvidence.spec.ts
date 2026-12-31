/** @fileoverview 验证读数依据弹窗与来源解析的权限控制、异常样本处理及趋势链接规则。 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mount, flushPromises, RouterLinkStub } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import type { BindingView, CollectPoint, PointSample } from '@dt/contracts'
import * as api from '@/api/collect'
import { useAuthStore } from '@/stores/auth'
import ReadingEvidenceDialog from '@/pages/DashboardView/components/ReadingEvidenceDialog.vue'
import {
  evidenceRows,
  resolveOrigins,
} from '@/pages/DashboardView/scripts/readingEvidence'

const row = {
  name: '03 号主机',
  nodeId: 'table',
  clear: vi.fn(),
  cells: ['temp', 'fixed', 'missing', 'same'].map((fieldKey) => ({
    fieldKey,
    label: fieldKey,
    text: '12.6 ℃',
  })),
}
const binding: BindingView = {
  id: 'b',
  fieldKey: 'temp',
  sourceKind: 'opcua',
  nodeKey: 's:temperature',
  staticValueJson: null,
  computeJson: null,
  detailJson: null,
  transformJson: null,
}
const bindings: BindingView[] = [
  binding,
  {
    ...binding,
    id: 'b2',
    fieldKey: 'fixed',
    sourceKind: 'static',
    nodeKey: null,
    staticValueJson: 12.6,
  },
  { ...binding, id: 'b3', fieldKey: 'same' },
]
const point: CollectPoint = {
  id: 'p',
  source_id: 's',
  node_key: 's:temperature',
  name: '水温',
  code: 'temperature',
  unit: '℃',
  address: 'INTERNAL',
  archive_enabled: true,
  archive_max_interval_ms: 30000,
  archive_retention_days: null,
  deadband: 0,
  sampling_interval_ms: 1000,
  data_type: 'float',
  created_at: '',
  updated_at: '',
}
const sample: PointSample = {
  state: 'ok',
  quality: 'good',
  value: 12.6,
  timestampMs: 123456,
}
beforeEach(() => {
  setActivePinia(createPinia())
  vi.spyOn(api, 'listPoints').mockResolvedValue({
    items: [point],
    total: 1,
    page: 1,
    size: 200,
  })
  vi.spyOn(api, 'getSource').mockResolvedValue({
    name: '冷站',
    id: 's',
    endpoint: 'INTERNAL',
  } as never)
})
afterEach(() => vi.restoreAllMocks())

/** 验证同一来源仅查询一次、趋势入口生成及收回权限后的清理。 */
it('同一来源只读一次，按稳定键打开对应趋势，收回权限即撤下入口', async () => {
  const auth = useAuthStore()
  auth.user = { permissions: ['collect:view'] } as never
  const wrapper = mount(ReadingEvidenceDialog, {
    props: { row, bindings, read: () => sample },
    global: { stubs: { teleport: true, RouterLink: RouterLinkStub } },
  })
  await flushPromises()
  expect(wrapper.text()).toContain('冷站 / 水温')
  expect(wrapper.text()).toContain('质量良好')
  expect(wrapper.text()).toContain('定值演示')
  expect(wrapper.text()).toContain('未绑定数据源')
  expect(wrapper.text()).not.toContain('INTERNAL')
  expect(wrapper.findAllComponents(RouterLinkStub)).toHaveLength(2)
  expect(wrapper.getComponent(RouterLinkStub).props('to')).toMatchObject({
    path: '/trend',
    query: { pointId: 'p', nodeKey: 's:temperature' },
  })
  auth.user = { permissions: [] } as never
  await flushPromises()
  expect(wrapper.text()).toContain('无采集查看权限')
  expect(wrapper.text()).not.toContain('冷站')
  expect(wrapper.findComponent(RouterLinkStub).exists()).toBe(false)
  expect(api.listPoints).toHaveBeenCalledTimes(1)
  expect(api.getSource).toHaveBeenCalledTimes(1)
  wrapper.unmount()
})
/** 验证无绑定、失败及陈旧样本均展示对应异常提示。 */
it('无绑定、陈旧或失败的样本不伪造正常时间和质量', () => {
  expect(
    evidenceRows(row, bindings, () => undefined, true)[0]?.sample,
  ).toContain('等待采样')
  expect(
    evidenceRows(
      row,
      bindings,
      () => ({ state: 'error', errorMessage: 'INTERNAL' }),
      true,
    )[0]?.sample,
  ).toContain('未取得有效读数')
  expect(
    evidenceRows(row, bindings, () => ({ ...sample, state: 'stale' }), true)[0]
      ?.sample,
  ).toContain('陈旧')
  expect(
    evidenceRows(row, [{ ...binding, nodeKey: null }], () => sample, true)[0]
      ?.origin,
  ).toContain('未配置')
})
/** 验证跨页点位精确匹配及非数值、失效或失败时的链接抑制。 */
it('精确查到后页点位，不给非数值点、失效键与获取失败伪造入口', async () => {
  const signal = new AbortController().signal
  const rows = evidenceRows(row, bindings, () => sample, true)
  vi.mocked(api.listPoints).mockResolvedValueOnce({
    items: [{ ...point, node_key: 's:temperature2' }],
    total: 2,
    page: 1,
    size: 1,
  })
  const result = await resolveOrigins(rows, bindings, signal)
  expect(result[0]?.link?.query.pointId).toBe('p')
  vi.mocked(api.listPoints).mockResolvedValue({
    items: [{ ...point, data_type: 'bool' }],
    total: 1,
    page: 1,
    size: 1,
  })
  expect((await resolveOrigins(rows, bindings, signal))[0]?.link).toBeNull()
  vi.mocked(api.listPoints).mockResolvedValue({
    items: [],
    total: 0,
    page: 1,
    size: 1,
  })
  expect((await resolveOrigins(rows, bindings, signal))[0]?.origin).toContain(
    '不可访问',
  )
  vi.mocked(api.listPoints).mockRejectedValue(new Error('internal'))
  expect((await resolveOrigins(rows, bindings, signal))[0]?.origin).toContain(
    '无法核对',
  )
})
