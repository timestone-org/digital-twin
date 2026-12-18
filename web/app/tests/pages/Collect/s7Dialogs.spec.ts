/** @fileoverview 西门子 S7 数据源表单、DB 地址构造器与 DB 块批量建点弹窗交互测试。 */
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type {
  CollectSourceCreateInput,
  CollectPointItemInput,
} from '@dt/contracts'

import * as collectApi from '@/api/collect'
import PointFormDialog from '@/pages/Collect/components/PointFormDialog.vue'
import S7DbBatchDialog from '@/pages/Collect/components/S7DbBatchDialog.vue'
import SourceFormDialog from '@/pages/Collect/components/SourceFormDialog.vue'

enableAutoUnmount(afterEach)

beforeAll(async () => {
  await import('pinyin-pro')
})

beforeEach(() => {
  document.body.innerHTML = ''
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('西门子 S7 配置弹窗', () => {
  it('新建 S7 数据源带型号预设、默认停用并组装合法 payload', async () => {
    const wrapper = mount(SourceFormDialog, {
      props: { modelValue: true, source: null, fixedProtocol: 's7' },
      attachTo: document.body,
      global: { stubs: { Teleport: true } },
    })
    await flushPromises()
    expect(wrapper.text()).toContain('优化的块访问')
    await wrapper.get('input[placeholder*="S7-1500"]').setValue('1号装配线 PLC')
    await wrapper
      .get('input[placeholder="s7://192.168.10.20:102"]')
      .setValue('s7://127.0.0.1:1102')
    await wrapper
      .get('input[placeholder="如：plant1_plc"]')
      .setValue('line1_s7')
    const createBtn = wrapper
      .findAll('button')
      .find((one) => one.text() === '创建')
    expect(createBtn).toBeDefined()
    await createBtn?.trigger('click')
    await flushPromises()

    const emitted = wrapper.emitted('create')
    expect(emitted).toBeDefined()
    const payload = emitted?.[0]?.[0] as CollectSourceCreateInput
    expect(payload).toMatchObject({
      protocol: 's7',
      endpoint: 's7://127.0.0.1:1102',
      read_mode: 'poll',
      is_enabled: false,
      options_json: expect.objectContaining({
        plc_model: 's7_1200',
        connection_mode: 'rack_slot',
        rack: '0',
        slot: '1',
      }),
    })
  })

  it('S7 点位表单支持粘贴西门子经典地址并一键转为规范寻址串', async () => {
    const wrapper = mount(PointFormDialog, {
      props: { modelValue: true, point: null, protocol: 's7' },
      attachTo: document.body,
      global: { stubs: { Teleport: true } },
    })
    await flushPromises()
    await wrapper.get('input[placeholder*="outlet_temp"]').setValue('motor_run')
    await wrapper.get('input[placeholder*="出口温度"]').setValue('电机运行')
    await wrapper
      .get('input[placeholder*="DB10:0:float32"]')
      .setValue('DB10.DBX4.3')
    await flushPromises()
    const convertBtn = wrapper
      .findAll('button')
      .find((one) => one.text() === '转为规范地址')
    expect(convertBtn).toBeDefined()
    await convertBtn?.trigger('click')
    await flushPromises()

    const saveBtn = wrapper
      .findAll('button')
      .find((one) => one.text() === '保存')
    await saveBtn?.trigger('click')
    await flushPromises()

    const emitted = wrapper.emitted('create')
    expect(emitted).toBeDefined()
    const item = emitted?.[0]?.[0] as CollectPointItemInput
    expect(item).toMatchObject({
      code: 'motor_run',
      name: '电机运行',
      address: 'DB10:4.3:bool',
      data_type: 'bool',
    })
  })

  it('S7 点位表单地址非法时阻止提交并在字段内联提示', async () => {
    const wrapper = mount(PointFormDialog, {
      props: { modelValue: true, point: null, protocol: 's7' },
      attachTo: document.body,
      global: { stubs: { Teleport: true } },
    })
    await flushPromises()
    await wrapper.get('input[placeholder*="outlet_temp"]').setValue('bad_pt')
    await wrapper.get('input[placeholder*="出口温度"]').setValue('非法地址')
    await wrapper
      .get('input[placeholder*="DB10:0:float32"]')
      .setValue('DB70000:0:int16')
    await flushPromises()
    const saveBtn = wrapper
      .findAll('button')
      .find((one) => one.text() === '保存')
    await saveBtn?.trigger('click')
    await flushPromises()
    expect(wrapper.emitted('create')).toBeUndefined()
    expect(wrapper.text()).toContain('DB 块编号')
  })

  it('DB 块批量生成弹窗解析示例源码并提交点位批次', async () => {
    vi.spyOn(collectApi, 'listPoints').mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      size: 200,
    })
    const createPoints = vi
      .spyOn(collectApi, 'createPoints')
      .mockImplementation((input) =>
        Promise.resolve({
          items: input.items.map((item, idx) => ({
            id: `p-${idx}`,
            source_id: input.source_id,
            node_key: `${input.source_id}:${item.code}`,
            code: item.code,
            name: item.name,
            description: item.description ?? null,
            address: item.address,
            data_type: item.data_type ?? 'float',
            unit: null,
            sampling_interval_ms: item.sampling_interval_ms ?? 1000,
            deadband: item.deadband ?? 0,
            archive_enabled: item.archive_enabled ?? true,
            archive_max_interval_ms: 60_000,
            archive_retention_days: item.archive_retention_days ?? null,
            created_at: '2026-12-18T00:00:00Z',
            updated_at: '2026-12-18T00:00:00Z',
          })),
          address_checks: [],
        }),
      )
    const wrapper = mount(S7DbBatchDialog, {
      props: { modelValue: true, sourceId: 'src-s7-1' },
      attachTo: document.body,
      global: { stubs: { Teleport: true } },
    })
    await flushPromises()

    const fillBtn = wrapper
      .findAll('button')
      .find((one) => one.text() === '填入 DB 源码示例')
    await fillBtn?.trigger('click')
    await flushPromises()
    const parseBtn = wrapper
      .findAll('button')
      .find((one) => one.text() === '解析并预览')
    await parseBtn?.trigger('click')
    await flushPromises()

    expect(wrapper.text()).toContain('DB10:0:float32')
    expect(wrapper.text()).toContain('DB10:12.0:bool')
    expect(wrapper.text()).toContain('DB10:14:string[20]')

    const submitBtn = wrapper
      .findAll('button')
      .find((one) => one.text().includes('创建 7 个点位'))
    expect(submitBtn).toBeDefined()
    await submitBtn?.trigger('click')
    await flushPromises()

    expect(createPoints).toHaveBeenCalledTimes(1)
    expect(createPoints.mock.calls[0]?.[0].items).toHaveLength(7)
    expect(wrapper.emitted('imported')).toHaveLength(1)
  })

  it('DB 块批量生成弹窗支持连续偏移阵列生成', async () => {
    vi.spyOn(collectApi, 'listPoints').mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      size: 200,
    })
    const wrapper = mount(S7DbBatchDialog, {
      props: { modelValue: true, sourceId: 'src-s7-2' },
      attachTo: document.body,
      global: { stubs: { Teleport: true } },
    })
    await flushPromises()
    const seriesTab = wrapper
      .findAll('button')
      .find((one) => one.text() === '连续偏移阵列生成')
    await seriesTab?.trigger('click')
    await flushPromises()
    const genBtn = wrapper
      .findAll('button')
      .find((one) => one.text() === '生成点位预览')
    await genBtn?.trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('DB10:0:float32')
    expect(wrapper.text()).toContain('DB10:28:float32')
    expect(wrapper.text()).toContain('创建 8 个点位')
  })
})
