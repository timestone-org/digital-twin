/** @fileoverview 空调观测源配置表单测试，覆盖房间机组联动、批次目录加载及竞态保护。 */
import type { AcUnit, Room, StartupBatch, StartupBatches } from '@dt/contracts'
import { DtCheckbox, DtInput, DtSelect } from '@dt/ui'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'

import * as hvac from '@/api/hvac'
import HvacSourceConfigForm from '@/pages/Modeling/Canvas/components/HvacSourceConfigForm.vue'
import { fieldsOf } from '@/pages/Modeling/Canvas/scripts/schemaForm'

const room: Room = {
  id: 'room-a',
  name: '试验房间',
  workshop: { id: 'workshop-a', name: '一号车间' },
  ac_unit_count: 1,
  created_at: '',
  updated_at: '',
}
const unit: AcUnit = {
  id: 'unit-a',
  name: '一号空调',
  serial: 'K01',
  room: { id: room.id, name: room.name },
  workshop: room.workshop,
  created_at: '',
  updated_at: '',
}
const fields = fieldsOf({
  type: 'object',
  required: ['room_id'],
  properties: {
    room_id: { type: 'string', title: '房间 UUID' },
    serial: { type: 'string', title: '空调序号' },
    running_set: {
      title: '运行组合',
      anyOf: [
        { type: 'array', items: { type: 'string' }, minItems: 2 },
        { type: 'null' },
      ],
      default: null,
    },
  },
})
const withPrecomputedBatch = [
  ...fields,
  ...fieldsOf({
    type: 'object',
    properties: {
      precomputed_batch_id: {
        title: '已算事件批次',
        anyOf: [{ type: 'string' }, { type: 'null' }],
        default: null,
      },
    },
  }),
]
const batch: StartupBatch = {
  id: 'batch-a',
  status: 'ready',
  is_current: true,
  params_fingerprint: 'fingerprint',
  logic_version: 2,
  window_start: '2026-07-01T00:00:00Z',
  window_end: '2026-08-14T00:00:00Z',
  shard_total: 1,
  shard_done: 1,
  episode_count: 180,
  unmatched_exclusion_count: 0,
  created_at: '',
  updated_at: '',
}

/**
 * 构造包含给定批次列表的启动批次接口响应。
 * @param items 批次列表项
 */
function batchResponse(...items: StartupBatch[]): StartupBatches {
  return {
    items,
    current: items[0] ?? null,
    coverage: [],
    expected_fingerprint: '',
    is_stale: false,
    source_range: null,
  }
}

/**
 * 挂载带已算事件批次字段的空调观测配置表单。
 * @param selected 初始选中的批次 ID
 */
function mountBatchForm(selected: string | null = null) {
  vi.spyOn(hvac, 'listRooms').mockResolvedValue({
    page: 1,
    size: 200,
    total: 2,
    items: [room, { ...room, id: 'room-b', name: '二号房间' }],
  })
  vi.spyOn(hvac, 'listAcUnits').mockResolvedValue({
    page: 1,
    size: 200,
    total: 1,
    items: [unit],
  })
  return mount(HvacSourceConfigForm, {
    props: {
      fields: withPrecomputedBatch,
      config: { room_id: room.id, precomputed_batch_id: selected },
      options: {
        tables: [],
        tablesState: 'ready',
        tablesNote: '',
        columns: [],
        columnsNote: '',
      },
      isReadonly: false,
    },
  })
}

afterEach(() => vi.restoreAllMocks())

/** 验证切回维持时长目标时重置输入模式且清空截止时间恢复为空值。 */
it('切回维持时长目标会清除趋势，清空截止恢复训练时钟', async () => {
  vi.spyOn(hvac, 'listRooms').mockResolvedValue({
    items: [],
    page: 1,
    size: 200,
    total: 0,
  })
  const config = {
    target: 'loss_minutes',
    input_mode: 'trend_5m',
    until: '2026-08-07T00:00:00Z',
  }
  const wrapper = mount(HvacSourceConfigForm, {
    props: {
      config,
      isReadonly: false,
      fields: fieldsOf({
        type: 'object',
        properties: {
          target: {
            type: 'string',
            title: '停机训练目标',
            enum: ['hold_minutes', 'loss_minutes'],
          },
          until: { type: 'string', title: '历史窗口结束时刻' },
        },
      }),
      options: {
        tables: [],
        tablesState: 'ready',
        tablesNote: '',
        columns: [],
        columnsNote: '',
      },
    },
  })
  await flushPromises()
  wrapper.getComponent(DtSelect).vm.$emit('update:modelValue', 'hold_minutes')
  wrapper.getComponent(DtInput).vm.$emit('update:modelValue', '')
  expect(wrapper.emitted('change')).toEqual([
    ['input_mode', 'snapshot'],
    ['target', 'hold_minutes'],
    ['until', null],
  ])
  wrapper.unmount()
})

/** 验证按所选房间查询机组目录并正确回填单机序号选项。 */
it('按所选房间检索真实机组并保留单机序号', async () => {
  vi.spyOn(hvac, 'listRooms').mockResolvedValue({
    page: 1,
    size: 200,
    total: 1,
    items: [room],
  })
  const units = vi.spyOn(hvac, 'listAcUnits').mockResolvedValue({
    page: 1,
    size: 200,
    total: 1,
    items: [unit],
  })
  const wrapper = mount(HvacSourceConfigForm, {
    props: {
      fields,
      config: { room_id: room.id, serial: null },
      options: {
        tables: [],
        tablesState: 'ready',
        tablesNote: '',
        columns: [],
        columnsNote: '',
      },
      isReadonly: false,
    },
  })
  await flushPromises()

  expect(units).toHaveBeenCalledWith(
    { room_id: room.id, page: 1, size: 200 },
    expect.any(AbortSignal),
  )
  const picker = wrapper
    .findAllComponents(DtSelect)
    .find((item) => item.props('label') === '空调序号')
  expect(picker?.props('options')).toContainEqual({
    value: 'K01',
    label: '一号空调（K01）',
  })
  picker?.vm.$emit('update:modelValue', 'K01')
  expect(wrapper.emitted('change')?.at(-1)).toEqual(['serial', 'K01'])
  wrapper.unmount()
})

/** 验证运行组合选项取自当前房间机组且与单机序号保持互斥清空。 */
it('组合选项使用当前房间机组，切换范围时清空互斥值', async () => {
  const other = { ...unit, id: 'unit-b', name: '二号空调', serial: 'K02' }
  vi.spyOn(hvac, 'listRooms').mockResolvedValue({
    page: 1,
    size: 200,
    total: 1,
    items: [{ ...room, ac_unit_count: 2 }],
  })
  vi.spyOn(hvac, 'listAcUnits').mockResolvedValue({
    page: 1,
    size: 200,
    total: 2,
    items: [unit, other],
  })
  const wrapper = mount(HvacSourceConfigForm, {
    props: {
      fields,
      config: { room_id: room.id, serial: 'K01', running_set: null },
      options: {
        tables: [],
        tablesState: 'ready',
        tablesNote: '',
        columns: [],
        columnsNote: '',
      },
      isReadonly: false,
    },
  })
  await flushPromises()
  expect(wrapper.emitted('status')?.at(-1)).toEqual([
    { message: '', hasDraft: false },
  ])

  const choices = wrapper.findAllComponents(DtCheckbox)
  expect(choices.map((choice) => choice.props('label'))).toEqual([
    '一号空调（K01）',
    '二号空调（K02）',
  ])
  choices[0]?.vm.$emit('update:modelValue', true)
  expect(wrapper.emitted('change')).toEqual([
    ['serial', null],
    ['running_set', ['K01']],
  ])
  await wrapper.setProps({
    config: { room_id: room.id, serial: null, running_set: ['K01'] },
  })
  choices[1]?.vm.$emit('update:modelValue', true)
  expect(wrapper.emitted('change')?.at(-1)).toEqual([
    'running_set',
    ['K01', 'K02'],
  ])
  const single = wrapper
    .findAllComponents(DtSelect)
    .find((item) => item.props('label') === '空调序号')
  single?.vm.$emit('update:modelValue', 'K02')
  expect(wrapper.emitted('change')?.slice(-2)).toEqual([
    ['running_set', null],
    ['serial', 'K02'],
  ])
  wrapper.unmount()
})

/** 验证已算事件批次仅展示就绪且非空的本地条目并支持清空回退默认。 */
it('已算事件批次只从本地目录选择，清空后恢复默认批次规则', async () => {
  const batches = vi
    .spyOn(hvac, 'getStartupBatches')
    .mockResolvedValue(
      batchResponse(
        batch,
        { ...batch, id: 'building', status: 'running' },
        { ...batch, id: 'empty', episode_count: 0 },
      ),
    )
  const wrapper = mountBatchForm()
  await flushPromises()
  expect(batches).toHaveBeenCalledWith(room.id, {
    includeSourceRange: false,
    signal: expect.any(AbortSignal),
  })
  const picker = wrapper
    .findAllComponents(DtSelect)
    .find((item) => item.props('label') === '已算事件批次')
  expect(picker?.props('options')).toEqual([
    expect.objectContaining({ value: '' }),
    {
      value: batch.id,
      label: expect.stringMatching(/2026-07-01.*2026-08-14/),
    },
  ])
  picker?.vm.$emit('update:modelValue', batch.id)
  expect(wrapper.emitted('change')?.at(-1)).toEqual([
    'precomputed_batch_id',
    batch.id,
  ])
  picker?.vm.$emit('update:modelValue', '')
  expect(wrapper.emitted('change')?.at(-1)).toEqual([
    'precomputed_batch_id',
    null,
  ])
  wrapper.unmount()
})

/** 验证切换房间清空已选批次并防止旧房间迟到结果覆盖新列表。 */
it('房间切换清空已选批次，旧目录的迟到结果不会覆盖新范围', async () => {
  let resolveOld: ((value: StartupBatches) => void) | undefined
  const lookup = vi
    .spyOn(hvac, 'getStartupBatches')
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveOld = resolve
        }),
    )
    .mockResolvedValueOnce(batchResponse({ ...batch, id: 'batch-b' }))
  const wrapper = mountBatchForm(batch.id)
  await flushPromises()
  const oldSignal = lookup.mock.calls[0]?.[1]?.signal
  const picker = wrapper
    .findAllComponents(DtSelect)
    .find((item) => item.props('label') === '房间 UUID')
  picker?.vm.$emit('update:modelValue', 'room-b')
  expect(wrapper.emitted('change')).toEqual([
    ['precomputed_batch_id', null],
    ['room_id', 'room-b'],
  ])
  await wrapper.setProps({
    config: { room_id: 'room-b', precomputed_batch_id: null },
  })
  resolveOld?.(batchResponse(batch))
  await flushPromises()
  expect(oldSignal?.aborted).toBe(true)
  const batchPicker = wrapper
    .findAllComponents(DtSelect)
    .find((item) => item.props('label') === '已算事件批次')
  expect(batchPicker?.props('options')).toEqual([
    expect.objectContaining({ value: '' }),
    expect.objectContaining({ value: 'batch-b' }),
  ])
  wrapper.unmount()
})

/** 验证批次目录请求失败时保留当前已选批次并展示错误提示。 */
it('批次目录读取失败仍保留既有选择并提示错误', async () => {
  vi.spyOn(hvac, 'getStartupBatches').mockRejectedValue(new Error('无访问权'))
  const wrapper = mountBatchForm(batch.id)
  await flushPromises()
  expect(wrapper.text()).toContain('暂时无法读取该房间的已算事件批次')
  const picker = wrapper
    .findAllComponents(DtSelect)
    .find((item) => item.props('label') === '已算事件批次')
  expect(picker?.props('options')).toEqual([
    expect.objectContaining({ value: '' }),
    {
      value: batch.id,
      label: expect.stringContaining('未列出的已选批次'),
    },
  ])
  expect(picker?.props('modelValue')).toBe(batch.id)
  wrapper.unmount()
})

/** 验证房间与机组选项能够拉取并汇总后续分页数据。 */
it('列出后续页中的房间和机组', async () => {
  const second = { ...unit, id: 'unit-b', serial: 'K02' }
  const rooms = vi.spyOn(hvac, 'listRooms').mockImplementation((query) =>
    Promise.resolve({
      page: query?.page ?? 1,
      size: 1,
      total: 2,
      items: query?.page === 2 ? [{ ...room, id: 'second-room' }] : [room],
    }),
  )
  const units = vi.spyOn(hvac, 'listAcUnits').mockImplementation((query) =>
    Promise.resolve({
      page: query?.page ?? 1,
      size: 1,
      total: 2,
      items: query?.page === 2 ? [second] : [unit],
    }),
  )
  const wrapper = mount(HvacSourceConfigForm, {
    props: {
      fields,
      config: { room_id: room.id },
      options: {
        tables: [],
        tablesState: 'ready',
        tablesNote: '',
        columns: [],
        columnsNote: '',
      },
      isReadonly: false,
    },
  })
  await flushPromises()
  expect(rooms).toHaveBeenCalledTimes(2)
  expect(units).toHaveBeenCalledTimes(2)
  const choices = wrapper
    .findAllComponents(DtSelect)
    .flatMap((select) => select.props('options'))
  expect(choices).toContainEqual(
    expect.objectContaining({ value: 'second-room' }),
  )
  expect(choices).toContainEqual(expect.objectContaining({ value: 'K02' }))
  wrapper.unmount()
})

it('关机观测算子读取该房间的关机事件批次目录', async () => {
  vi.spyOn(hvac, 'listRooms').mockResolvedValue({
    page: 1,
    size: 200,
    total: 1,
    items: [room],
  })
  vi.spyOn(hvac, 'listAcUnits').mockResolvedValue({
    page: 1,
    size: 200,
    total: 1,
    items: [unit],
  })
  const shutdownBatches = vi
    .spyOn(hvac, 'getShutdownBatches')
    .mockResolvedValue(batchResponse({ ...batch, id: 'shutdown-batch-1' }))
  const wrapper = mount(HvacSourceConfigForm, {
    props: {
      operatorCode: 'hvac_shutdown_source',
      fields: withPrecomputedBatch,
      config: { room_id: room.id, precomputed_batch_id: null },
      options: {
        tables: [],
        tablesState: 'ready',
        tablesNote: '',
        columns: [],
        columnsNote: '',
      },
      isReadonly: false,
    },
  })
  await flushPromises()
  expect(shutdownBatches).toHaveBeenCalledWith(room.id, {
    includeSourceRange: false,
    signal: expect.any(AbortSignal),
  })
  const picker = wrapper
    .findAllComponents(DtSelect)
    .find((item) => item.props('label') === '已算事件批次')
  expect(picker?.props('options')).toContainEqual(
    expect.objectContaining({ value: 'shutdown-batch-1' }),
  )
  wrapper.unmount()
})
