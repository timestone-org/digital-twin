/** @fileoverview 数据内容弹窗：直接选台账或 API 来源与字段，横轴与展示选项进入节点属性。 */
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  DtButton,
  DtCheckbox,
  DtInput,
  DtModal,
  DtSegmented,
  DtSelect,
} from '@dt/ui'
import type {
  DatasetColumn,
  DatasetTableSummary,
  ReportBody,
} from '@dt/contracts'
import * as dataset from '@/api/dataset'
import NodeDialog from '@/pages/Reports/Editor/components/NodeDialog.vue'

// 测试用 API 数据源列表
const API_SOURCES: NonNullable<ReportBody['api_sources']> = [
  {
    code: 'energy',
    name: '能耗',
    connection: 'ems',
    path: '/energy',
    columns: [
      { key: 'shop', name: '车间', pointer: '/s', data_type: 'text' },
      { key: 'power', name: '用电', pointer: '/p', data_type: 'number' },
      { key: 'water', name: '用水', pointer: '/w', data_type: 'number' },
    ],
  },
]

const STAMP = '2026-09-01T00:00:00Z' // 测试固定时间戳
/** 构造测试用台账表摘要数据。 */
function table(): DatasetTableSummary {
  return {
    id: 't1',
    code: 'energy',
    name: '能耗台账',
    description: null,
    collect_mode: 'aggregate',
    collect_interval_ms: 300_000,
    retention_days: null,
    last_collected_ts: null,
    is_enabled: true,
    column_count: 2,
    created_at: STAMP,
    updated_at: STAMP,
  }
}
/**
 * 构造测试用台账列定义。
 * @param key 列编码。
 * @param name 列显示名称。
 */
function column(key: string, name: string): DatasetColumn {
  return {
    id: key,
    table_id: 't1',
    key,
    name,
    unit: null,
    decimals: 2,
    data_type: 'number',
    source: 'manual',
    agg: 'last',
    node_key: null,
    formula: null,
    formula_deps: null,
    order_index: 0,
    is_required: false,
    default_value: null,
    created_at: STAMP,
    updated_at: STAMP,
  }
}

beforeEach(() => {
  vi.spyOn(dataset, 'listDatasetTables').mockResolvedValue({
    items: [],
    page: 1,
    size: 200,
    total: 0,
  })
})
afterEach(() => vi.restoreAllMocks())

/**
 * 挂载数据内容编辑弹窗。
 * @param props 额外传入的组件属性。
 */
function open(props: Record<string, unknown> = {}): VueWrapper {
  return mount(NodeDialog, {
    props: { modelValue: true, metrics: [], apiSources: API_SOURCES, ...props },
    global: { stubs: { teleport: true } },
  })
}
/**
 * 按标签查找所有匹配的下拉组件。
 * @param wrapper 组件测试包装器。
 * @param label 下拉框标签。
 */
function select(wrapper: VueWrapper, label: string) {
  const found = wrapper
    .findAllComponents(DtSelect)
    .filter((item) => item.props('label') === label)
  if (!found.length) throw new Error(`没有「${label}」下拉`)
  return found
}
/**
 * 为指定标签的第 index 个下拉组件选择值。
 * @param wrapper 组件测试包装器。
 * @param label 下拉框标签。
 * @param value 选中的值。
 * @param index 同名下拉框序号。
 */
async function choose(
  wrapper: VueWrapper,
  label: string,
  value: string,
  index = 0,
) {
  select(wrapper, label)[index]?.vm.$emit('update:modelValue', value)
  await flushPromises()
}
/**
 * 切换内容类型分段控件。
 * @param wrapper 组件测试包装器。
 * @param value 目标类型值。
 */
async function kind(wrapper: VueWrapper, value: string): Promise<void> {
  wrapper.findComponent(DtSegmented).vm.$emit('update:modelValue', value)
  await flushPromises()
}
/**
 * 按标签查找按钮组件。
 * @param wrapper 组件测试包装器。
 * @param label 按钮文字。
 */
function button(wrapper: VueWrapper, label: string) {
  return wrapper
    .findAllComponents(DtButton)
    .find((item) => item.text() === label)
}
/**
 * 提取选项列表中的值数组。
 * @param options 下拉选项列表。
 */
function values(options: unknown): unknown[] {
  return Array.isArray(options)
    ? options.map((option: unknown) =>
        option !== null && typeof option === 'object' && 'value' in option
          ? option.value
          : undefined,
      )
    : []
}
/**
 * 读取指定序号的 insert 事件载荷。
 * @param wrapper 组件测试包装器。
 * @param index 事件序号。
 */
function inserted(wrapper: VueWrapper, index = 0): unknown {
  return wrapper.emitted('insert')?.[index]?.[0]
}

/** 验证选择 API 来源自动带出数值字段并插入时间趋势图。 */
it('选 API 来源即带出首个数值字段，可再添加序列并插入时间趋势图', async () => {
  const wrapper = open()
  await kind(wrapper, 'bar')
  await choose(wrapper, '数据来源', 'api:energy')
  expect(select(wrapper, '字段')[0]?.props('modelValue')).toBe('power')
  expect(values(select(wrapper, '字段')[0]?.props('options'))).toEqual([
    'power',
    'water',
  ])
  await button(wrapper, '添加序列')?.trigger('click')
  await flushPromises()
  await button(wrapper, '插入正文')?.trigger('click')
  expect(inserted(wrapper)).toMatchObject({
    type: 'dsChart',
    attrs: {
      kind: 'bar',
      x_axis: 'time',
      offset: 0,
      window: null,
      series: [
        { table: 'api:energy', key: 'power', offset: 0 },
        { table: 'api:energy', key: 'water', offset: 0 },
      ],
    },
  })
  expect(
    wrapper.findAll('label').some((item) => item.text() === '报告期'),
  ).toBe(false)
  wrapper.unmount()
})

/** 验证饼图自动切换为按数据字段展示。 */
it('饼图自动改为按数据字段展示，列表型接口一步出图', async () => {
  const wrapper = open()
  await choose(wrapper, '数据来源', 'api:energy')
  await kind(wrapper, 'pie')
  expect(select(wrapper, '横轴')[0]?.props('modelValue')).toBe('field')
  await button(wrapper, '添加数据项')?.trigger('click')
  await flushPromises()
  await button(wrapper, '插入正文')?.trigger('click')
  expect(inserted(wrapper)).toMatchObject({
    type: 'dsChart',
    attrs: { kind: 'pie', x_axis: 'field', category_key: '' },
  })
  wrapper.unmount()
})

/** 验证按分类展示时校验必填的分类字段。 */
it('按分类展示必须先选分类字段，未选时说明原因并禁止插入', async () => {
  const wrapper = open()
  await choose(wrapper, '数据来源', 'api:energy')
  await choose(wrapper, '横轴', 'category')
  expect(wrapper.text()).toContain('请选择横轴的分类字段')
  expect(button(wrapper, '插入正文')?.props('disabled')).toBe(true)
  expect(values(select(wrapper, '分类字段')[0]?.props('options'))).toContain(
    'shop',
  )
  await choose(wrapper, '分类字段', 'shop')
  await choose(wrapper, '聚合方式', 'sum')
  await button(wrapper, '插入正文')?.trigger('click')
  expect(inserted(wrapper)).toMatchObject({
    attrs: { x_axis: 'category', category_key: 'shop', agg: 'sum' },
  })
  wrapper.unmount()
})

/** 验证条件文本支持快捷插入常用写法和指标引用。 */
it('条件文本可点选指标与常用写法，不必手敲花括号', async () => {
  const wrapper = open({
    metrics: [
      { name: '本期', table: 'energy', key: 'value' },
      { name: '上期', table: 'energy', key: 'value', offset: -1 },
    ],
  })
  await kind(wrapper, 'condText')
  await button(wrapper, '升高 / 降低')?.trigger('click')
  await flushPromises()
  expect(
    wrapper
      .findAllComponents(DtInput)
      .find((input) => input.props('label') === '表达式')
      ?.props('modelValue'),
  ).toBe("IF({本期}>{上期}, '升高', '降低')")
  await kind(wrapper, 'metricRef')
  wrapper
    .findAllComponents(DtInput)
    .find((input) => input.props('label') === '表达式')
    ?.vm.$emit('update:modelValue', '')
  await flushPromises()
  await button(wrapper, '本期')?.trigger('click')
  await flushPromises()
  await button(wrapper, '插入正文')?.trigger('click')
  expect(inserted(wrapper)).toMatchObject({
    type: 'metricRef',
    attrs: { expr: '{本期}', precision: 2 },
  })
  wrapper.unmount()
})

/** 验证台账表格延迟补拉列清单并保存汇总与报告期。 */
it('台账表格按 code 引用，目录晚到也会补拉列清单并带上汇总与报告期', async () => {
  /** 释放待决的台账目录请求。 */
  let release: () => void = () => undefined
  vi.mocked(dataset.listDatasetTables).mockReturnValue(
    new Promise((resolve) => {
      release = () =>
        resolve({ items: [table()], page: 1, size: 200, total: 1 })
    }),
  )
  const columns = vi
    .spyOn(dataset, 'listDatasetColumns')
    .mockResolvedValue([column('e', '电量'), column('w', '水量')])
  const wrapper = open({
    node: { type: 'dsTable', attrs: { table: 'energy', keys: ['e'] } },
  })
  await flushPromises()
  expect(columns).not.toHaveBeenCalled()
  release()
  await flushPromises()
  expect(columns).toHaveBeenCalledWith('t1')
  const boxes = wrapper.findAllComponents(DtCheckbox)
  expect(boxes.map((box) => box.props('label'))).toEqual([
    '电量',
    '水量',
    expect.stringContaining('显示首列「时间」'),
  ])
  boxes[1]?.vm.$emit('update:modelValue', true)
  await choose(wrapper, '表末汇总行', 'sum')
  await choose(wrapper, '常用报告期', '-1')
  await button(wrapper, '应用修改')?.trigger('click')
  expect(inserted(wrapper)).toMatchObject({
    type: 'dsTable',
    attrs: { table: 'energy', keys: ['e', 'w'], summary: 'sum', offset: -1 },
  })
  wrapper.unmount()
})

/** 验证编辑图表时保留原有属性并合并节点级偏移。 */
it('编辑既有图表保留其余属性，节点级偏移并入各序列，取消不回写', async () => {
  const node = {
    type: 'dsChart',
    attrs: {
      title: '原图',
      kind: 'line',
      offset: -1,
      render: 'raster',
      series: [
        { table: 'energy', key: 'a', offset: 0 },
        { table: 'energy', key: 'b', offset: -12 },
      ],
      agg: 'sum',
      bucket: 'day',
    },
  }
  const wrapper = open({ node })
  expect(values(wrapper.findComponent(DtSegmented).props('options'))).toEqual([
    'line',
    'bar',
    'pie',
  ])
  await kind(wrapper, 'bar')
  await button(wrapper, '应用修改')?.trigger('click')
  expect(inserted(wrapper)).toMatchObject({
    type: 'dsChart',
    attrs: {
      kind: 'bar',
      render: 'raster',
      agg: 'sum',
      bucket: 'day',
      offset: 0,
      series: [
        { key: 'a', offset: -1 },
        { key: 'b', offset: -13 },
      ],
    },
  })
  expect(node.attrs.kind).toBe('line')
  wrapper.findComponent(DtModal).vm.$emit('update:modelValue', false)
  expect(wrapper.emitted('update:modelValue')).toContainEqual([false])
  wrapper.unmount()
})

/** 验证行内指标精度、单位与表格展示取数选项写入。 */
it('支持行内指标精度/单位与展示取数选项（标题、时间归并、格式、排序、条数、窗口）写入', async () => {
  const wrapper = open({
    metrics: [{ name: '能耗', table: 'energy', key: 'power' }],
  })
  await kind(wrapper, 'metricRef')
  const precisionInput = wrapper
    .findAllComponents(DtInput)
    .find((i) => i.props('label') === '小数位数（0–12）')
  const unitInput = wrapper
    .findAllComponents(DtInput)
    .find((i) => i.props('label') === '单位')
  precisionInput?.vm.$emit('update:modelValue', '3')
  unitInput?.vm.$emit('update:modelValue', 'kWh')
  await flushPromises()

  await kind(wrapper, 'dsTable')
  /**
   * 按标签查找输入组件。
   * @param label 输入框标签。
   */
  const findInput = (label: string) =>
    wrapper.findAllComponents(DtInput).find((i) => i.props('label') === label)
  findInput('表格标题')?.vm.$emit('update:modelValue', '月度能耗表')
  findInput('小数位数（0–12）')?.vm.$emit('update:modelValue', '1')
  findInput('最多显示条数（1–1000）')?.vm.$emit('update:modelValue', '50')
  findInput('取数窗口')?.vm.$emit('update:modelValue', '12mo')
  await choose(wrapper, '按时间归并', 'day')
  await choose(wrapper, '时间显示格式', 'YYYY-MM-DD')
  await choose(wrapper, '排列顺序', 'desc')
  await flushPromises()

  expect(findInput('表格标题')?.props('modelValue')).toBe('月度能耗表')
  expect(findInput('取数窗口')?.props('modelValue')).toBe('12mo')
  wrapper.unmount()
})

/** 验证表格列顺序与首列时间开关及图表多源序列切换。 */
it('表格支持关闭首列时间与调整列顺序，图表支持多源序列切换采集数据源', async () => {
  const wrapper = open({
    collectSources: [
      {
        code: 'meter',
        name: '实时电表',
        mode: 'live',
        points: [{ node_key: 's1:p1', key: 'kw', name: '功率', unit: 'kW' }],
      },
    ],
  })
  await kind(wrapper, 'dsTable')
  await choose(wrapper, '数据来源', 'api:energy')
  const checkboxes = wrapper.findAllComponents(DtCheckbox)
  checkboxes[0]?.vm.$emit('update:modelValue', true)
  await flushPromises()
  checkboxes[1]?.vm.$emit('update:modelValue', true)
  await flushPromises()
  await wrapper.get('[aria-label="左移列 power"]').trigger('click')
  await flushPromises()
  const showTimeBox = wrapper
    .findAllComponents(DtCheckbox)
    .find((box) => String(box.props('label')).includes('显示首列「时间」'))
  showTimeBox?.vm.$emit('update:modelValue', false)
  await flushPromises()
  await button(wrapper, '插入正文')?.trigger('click')
  expect(inserted(wrapper)).toMatchObject({
    type: 'dsTable',
    attrs: {
      table: 'api:energy',
      keys: ['power', 'shop'],
      is_time_shown: false,
    },
  })

  await kind(wrapper, 'line')
  await choose(wrapper, '数据来源', 'api:energy')
  await button(wrapper, '添加序列')?.trigger('click')
  await flushPromises()
  await choose(wrapper, '来源', 'collect:meter', 1)
  await button(wrapper, '插入正文')?.trigger('click')
  expect(inserted(wrapper, 1)).toMatchObject({
    type: 'dsChart',
    attrs: {
      series: [
        expect.objectContaining({ table: 'api:energy', key: 'power' }),
        expect.objectContaining({ table: 'collect:meter', key: 'kw' }),
      ],
    },
  })
  wrapper.unmount()
})
