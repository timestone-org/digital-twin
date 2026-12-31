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
import { DtFilePicker, DtSelect } from '@dt/ui'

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

/** 验证西门子 S7 数据源、点位与 DB 块批量弹窗的交互行为。 */
describe('西门子 S7 配置弹窗', () => {
  /** 验证新建 S7 数据源带型号预设、默认停用并输出合法载荷。 */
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

  /** 验证经典 S7 地址可一键转换为规范寻址串并提交。 */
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

  /** 验证非法 S7 地址会阻止提交并显示内联错误提示。 */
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

  /** 验证 DB 块批量弹窗可解析示例源码并提交点位批次。 */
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

  /** 验证 DB 块批量弹窗支持连续偏移阵列生成预览。 */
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

  /** 验证 DB 块批量弹窗支持上传源文件、冲突去重及全选与清空操作。 */
  it('DB 块批量生成弹窗支持上传 .db 源文件、自动去重冲突编码与清空/全选', async () => {
    vi.spyOn(collectApi, 'listPoints').mockResolvedValue({
      items: [
        {
          id: 'old-1',
          source_id: 'src-s7-3',
          node_key: 'src-s7-3:oven_temp',
          code: 'oven_temp',
          name: '已有炉温',
          description: null,
          address: 'DB25:0:float32',
          data_type: 'float',
          unit: null,
          sampling_interval_ms: 1000,
          deadband: 0,
          archive_enabled: true,
          archive_max_interval_ms: 60_000,
          archive_retention_days: null,
          created_at: '2026-12-18T00:00:00Z',
          updated_at: '2026-12-18T00:00:00Z',
        },
      ],
      total: 1,
      page: 1,
      size: 200,
    })
    const wrapper = mount(S7DbBatchDialog, {
      props: { modelValue: true, sourceId: 'src-s7-3' },
      attachTo: document.body,
      global: { stubs: { Teleport: true } },
    })
    await flushPromises()

    const dbFile = {
      name: 'DB25_Line2.db',
      text: () =>
        Promise.resolve(
          '\uFEFFDATA_BLOCK "DB25"\nSTRUCT\n  Oven_Temp : Real; // 炉膛温度\n  Motor_Rpm : Int; // 转速\nEND_STRUCT;\nEND_DATA_BLOCK',
        ),
    } as File
    wrapper.findComponent(DtFilePicker).vm.$emit('select', [dbFile])
    await flushPromises()

    expect(wrapper.text()).toContain('DB25_Line2.db')
    expect(wrapper.text()).toContain('DB25:0:float32')
    expect(wrapper.text()).toContain('自动去重冲突编码')

    const dedupeBtn = wrapper
      .findAll('button')
      .find((one) => one.text() === '自动去重冲突编码')
    await dedupeBtn?.trigger('click')
    await flushPromises()
    expect(wrapper.text()).not.toContain('自动去重冲突编码')

    const clearBtn = wrapper
      .findAll('button')
      .find((one) => one.text() === '清空选择')
    await clearBtn?.trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('创建 0 个点位')

    const allBtn = wrapper
      .findAll('button')
      .find((one) => one.text() === '全选全部')
    await allBtn?.trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('创建 2 个点位')
  })

  /** 验证批量预览支持问题定位、关键词筛选及字符串长度配置联动。 */
  it('DB 块批量预览支持关键词筛选、定位首个问题以及字符串阵列长度联动', async () => {
    vi.spyOn(collectApi, 'listPoints').mockResolvedValue({
      items: [
        {
          id: 'old-1',
          source_id: 'src-s7-4',
          node_key: 'src-s7-4:temp_22',
          code: 'temp_22',
          name: '已有温区 22',
          description: null,
          address: 'DB10:84:float32',
          data_type: 'float',
          unit: null,
          sampling_interval_ms: 1000,
          deadband: 0,
          archive_enabled: true,
          archive_max_interval_ms: 60_000,
          archive_retention_days: null,
          created_at: '2026-12-18T00:00:00Z',
          updated_at: '2026-12-18T00:00:00Z',
        },
      ],
      total: 1,
      page: 1,
      size: 200,
    })
    const wrapper = mount(S7DbBatchDialog, {
      props: { modelValue: true, sourceId: 'src-s7-4' },
      attachTo: document.body,
      global: { stubs: { Teleport: true } },
    })
    await flushPromises()

    await wrapper
      .findAll('button')
      .find((one) => one.text() === '连续偏移阵列生成')
      ?.trigger('click')
    await flushPromises()

    const countInputs = wrapper.findAll('input[type="text"], input:not([type])')
    const countInput = countInputs.find(
      (one) => (one.element as HTMLInputElement).value === '8',
    )
    await countInput?.setValue('25')
    await countInput?.trigger('change')
    await flushPromises()

    await wrapper
      .findAll('button')
      .find((one) => one.text() === '生成点位预览')
      ?.trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('定位首个问题')

    await wrapper
      .findAll('button')
      .find((one) => one.text() === '定位首个问题')
      ?.trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('DB10:84:float32')

    const filterInput = wrapper.get('input[aria-label="筛选待创建 S7 点位"]')
    await filterInput.setValue('温区 22')
    await flushPromises()
    expect(wrapper.text()).toContain('DB10:84:float32')
    expect(wrapper.text()).not.toContain('DB10:0:float32')

    const typeSelect = wrapper.findAllComponents(DtSelect)[1]
    typeSelect?.vm.$emit('update:modelValue', 'string')
    await flushPromises()
    expect(wrapper.text()).toContain('字符长度（1–200）')
  })

  /** 验证 DB 块批量建点提交期间通过 prevent-close 阻断遮罩、按键与头部关闭。 */
  it('DB 块批量建点提交进行中阻止通过遮罩、Esc 与头部关闭按钮关闭弹窗', async () => {
    vi.spyOn(collectApi, 'listPoints').mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      size: 200,
    })
    let finish: (() => void) | undefined
    vi.spyOn(collectApi, 'createPoints').mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ items: [], address_checks: [] })
        }),
    )
    const wrapper = mount(S7DbBatchDialog, {
      props: { modelValue: true, sourceId: 'src-s7-busy' },
      attachTo: document.body,
      global: { stubs: { Teleport: true } },
    })
    await flushPromises()

    await wrapper
      .findAll('button')
      .find((one) => one.text() === '连续偏移阵列生成')
      ?.trigger('click')
    await flushPromises()
    await wrapper
      .findAll('button')
      .find((one) => one.text() === '生成点位预览')
      ?.trigger('click')
    await flushPromises()
    await wrapper
      .findAll('button')
      .find((one) => one.text().includes('创建 8 个点位'))
      ?.trigger('click')
    await flushPromises()

    expect(
      wrapper.get('button[aria-label="关闭"]').attributes('disabled'),
    ).toBeDefined()
    await wrapper.get('.dt-modal__backdrop').trigger('click')
    await wrapper.get('.dt-modal').trigger('keydown', { key: 'Escape' })
    await wrapper.get('.dt-modal').trigger('keydown', { key: 'Escape' })
    await flushPromises()
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()

    finish?.()
    await flushPromises()
    expect(
      wrapper.get('button[aria-label="关闭"]').attributes('disabled'),
    ).toBeUndefined()
  })
})
