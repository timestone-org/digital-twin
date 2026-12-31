/** @fileoverview 指标、数据节点与页面设置的组件接线。 */
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DtButton,
  DtCheckbox,
  DtIconButton,
  DtInput,
  DtModal,
  DtSelect,
} from '@dt/ui'
import * as dataset from '@/api/dataset'
import MetricPanel from '@/pages/Reports/Editor/components/MetricPanel.vue'
import PageDialog from '@/pages/Reports/Editor/components/PageDialog.vue'
import CreateTemplateDialog from '@/pages/Reports/Templates/components/CreateTemplateDialog.vue'

afterEach(() => vi.restoreAllMocks())
/**
 * 点击添加指标按钮以展开指标表单。
 * @param wrapper 已挂载的指标面板包装器。
 */
async function openMetricForm(wrapper: VueWrapper): Promise<void> {
  await wrapper
    .findAllComponents(DtButton)
    .find((button) => button.text() === '添加指标')
    ?.trigger('click')
}
/** 验证指标表单默认收起并在点击添加后展开。 */
it('指标表单默认收起，点击添加才展开', async () => {
  vi.spyOn(dataset, 'listDatasetTables').mockResolvedValue({
    items: [],
    page: 1,
    size: 200,
    total: 0,
  })
  const wrapper = mount(MetricPanel, {
    props: { modelValue: [], disabled: false },
  })
  await flushPromises()
  expect(wrapper.findAllComponents(DtInput)).toHaveLength(0)
  await wrapper
    .findAllComponents(DtButton)
    .find((button) => button.text() === '添加指标')
    ?.trigger('click')
  expect(
    wrapper
      .findAllComponents(DtInput)
      .some((input) => input.props('label') === '指标名称'),
  ).toBe(true)
  wrapper.unmount()
})
/** 报告配置交互测试集。 */
describe('报告配置交互', () => {
  /** 验证派生指标可添加并触发更新事件。 */
  it('派生指标可添加并插入正文', async () => {
    vi.spyOn(dataset, 'listDatasetTables').mockResolvedValue({
      items: [],
      page: 1,
      size: 200,
      total: 0,
    })
    const wrapper = mount(MetricPanel, {
      props: { modelValue: [], disabled: false },
    })
    await flushPromises()
    await openMetricForm(wrapper)
    wrapper.findComponent(DtInput).vm.$emit('update:modelValue', '变化')
    wrapper.findComponent(DtSelect).vm.$emit('update:modelValue', 'expr')
    await flushPromises()
    wrapper
      .findAllComponents(DtInput)
      .find((input) => input.props('label') === '指标表达式')
      ?.vm.$emit('update:modelValue', '100-80')
    await wrapper
      .findAllComponents(DtButton)
      .find((button) => button.text() === '确认添加')
      ?.trigger('click')
    expect(wrapper.emitted('update:modelValue')?.[0]?.[0]).toEqual([
      expect.objectContaining({ name: '变化', mode: 'expr', expr: '100-80' }),
    ])
    wrapper.unmount()
  })
  /** 验证纸张设置以厘米保存并保留页眉页脚与水印。 */
  it('纸张设置使用厘米并保留页眉页脚', async () => {
    const wrapper = mount(PageDialog, {
      props: {
        modelValue: false,
        page: {
          margins_cm: { left: 2, right: 2 },
          header: '页眉',
          footer: '页脚',
          orientation: 'landscape',
          watermark: { text: '内部资料', font_size_pt: 18, rotation: -35 },
        },
      },
      global: { stubs: { teleport: true } },
    })
    await wrapper.setProps({ modelValue: true })
    await flushPromises()
    await wrapper
      .findAllComponents(DtButton)
      .find((button) => button.text() === '应用')
      ?.trigger('click')
    expect(wrapper.emitted('save')?.[0]?.[0]).toEqual(
      expect.objectContaining({
        orientation: 'landscape',
        header: '页眉',
        footer: '页脚',
        margins_cm: expect.objectContaining({ left: 2, right: 2 }),
        watermark: {
          text: '内部资料',
          font_size_pt: 18,
          rotation: -35,
        },
      }),
    )
    wrapper.unmount()
  })
})

/** 验证页面设置弹窗中全部字段均可修改并提交。 */
it('页面设置的每个字段都能实际修改', async () => {
  const wrapper = mount(PageDialog, {
    props: { modelValue: false, page: {} },
    global: { stubs: { teleport: true } },
  })
  await wrapper.setProps({ modelValue: true })
  const values: Record<string, string> = {
    '上边距（厘米）': '1',
    '下边距（厘米）': '2',
    '左边距（厘米）': '3',
    '右边距（厘米）': '4',
    '正文字号（磅）': '14',
    页眉: '新的页眉',
    页脚: '新的页脚',
    水印文字: '内部资料',
  }
  for (const input of wrapper.findAllComponents(DtInput))
    input.vm.$emit(
      'update:modelValue',
      values[input.props('label') ?? ''] ?? '',
    )
  for (const select of wrapper.findAllComponents(DtSelect)) {
    const label = select.props('label')
    if (label === '纸张') select.vm.$emit('update:modelValue', 'A3')
    else if (label === '方向') select.vm.$emit('update:modelValue', 'landscape')
    else if (label === '正文字体')
      select.vm.$emit('update:modelValue', '微软雅黑')
  }
  wrapper.findComponent(DtCheckbox).vm.$emit('update:modelValue', true)
  await flushPromises()
  await wrapper
    .findAllComponents(DtButton)
    .find((button) => button.text() === '应用')
    ?.trigger('click')
  expect(wrapper.emitted('save')?.[0]?.[0]).toEqual(
    expect.objectContaining({
      size: 'A3',
      orientation: 'landscape',
      font_family: '微软雅黑',
      font_size_pt: 14,
      is_toc_enabled: true,
      header: '新的页眉',
      footer: '新的页脚',
      watermark: { text: '内部资料', font_size_pt: 48, rotation: -45 },
      margins_cm: { top: 1, bottom: 2, left: 3, right: 4 },
    }),
  )
  wrapper.findComponent(DtModal).vm.$emit('update:modelValue', false)
  expect(wrapper.emitted('update:modelValue')).toContainEqual([false])
  wrapper.unmount()
})

/** 验证已有指标支持编辑并保留引用名称。 */
it('已有指标可编辑并保留正文引用名称', async () => {
  vi.spyOn(dataset, 'listDatasetTables').mockResolvedValue({
    items: [],
    page: 1,
    size: 200,
    total: 0,
  })
  const wrapper = mount(MetricPanel, {
    props: {
      modelValue: [{ name: '同比', mode: 'expr', expr: '20' }],
      disabled: false,
    },
  })
  await flushPromises()
  await wrapper.get('[aria-label="编辑指标 同比"]').trigger('click')
  wrapper
    .findAllComponents(DtInput)
    .find((input) => input.props('label') === '指标表达式')
    ?.vm.$emit('update:modelValue', '40')
  await wrapper
    .findAllComponents(DtButton)
    .find((button) => button.text() === '保存指标修改')
    ?.trigger('click')
  expect(wrapper.emitted('update:modelValue')?.[0]?.[0]).toEqual([
    expect.objectContaining({ name: '同比', expr: '40' }),
  ])
  wrapper.unmount()
})

/** 验证文本类型接口字段默认使用最新值并隐藏数值聚合。 */
it('API 文本字段自动使用最新值并隐藏数值聚合', async () => {
  vi.spyOn(dataset, 'listDatasetTables').mockResolvedValue({
    items: [],
    total: 0,
    page: 1,
    size: 200,
  })
  const wrapper = mount(MetricPanel, {
    props: {
      modelValue: [],
      disabled: false,
      apiSources: [
        {
          code: 'status',
          name: '运行状态',
          connection: 'ems',
          path: '/status',
          columns: [
            {
              key: 'label',
              name: '状态',
              pointer: '/label',
              data_type: 'text',
            },
          ],
        },
      ],
    },
  })
  await flushPromises()
  await openMetricForm(wrapper)
  wrapper
    .findAllComponents(DtSelect)
    .find((select) => select.props('label') === '数据来源')
    ?.vm.$emit('update:modelValue', 'api:status')
  await flushPromises()
  wrapper
    .findAllComponents(DtSelect)
    .find((select) => select.props('label') === '数据字段')
    ?.vm.$emit('update:modelValue', 'label')
  await flushPromises()
  const modeSelect = wrapper
    .findAllComponents(DtSelect)
    .find((select) => select.props('label') === '取数方式')
  expect(modeSelect?.props('modelValue')).toBe('latest')
  expect(modeSelect?.props('options')).not.toContainEqual(
    expect.objectContaining({ value: 'sum' }),
  )
  wrapper.unmount()
})

/**
 * 设置指标表单中指定标签的下拉选项值。
 * @param wrapper 已挂载的指标面板包装器。
 * @param label 下拉框标签文案。
 * @param value 待选中的选项值。
 */
function setMetricSelect(
  wrapper: VueWrapper,
  label: string,
  value: string,
): void {
  wrapper
    .findAllComponents(DtSelect)
    .find((select) => select.props('label') === label)
    ?.vm.$emit('update:modelValue', value)
}
/**
 * 设置指标表单中指定标签的输入框值。
 * @param wrapper 已挂载的指标面板包装器。
 * @param label 输入框标签文案。
 * @param value 待填写的文本值。
 */
function setMetricInput(
  wrapper: VueWrapper,
  label: string,
  value: string,
): void {
  wrapper
    .findAllComponents(DtInput)
    .find((input) => input.props('label') === label)
    ?.vm.$emit('update:modelValue', value)
}
/** 验证数值型接口指标保存聚合口径并支持取消编辑、插入与移除。 */
it('API 数值指标保存聚合口径，支持取消编辑和删除', async () => {
  vi.spyOn(dataset, 'listDatasetTables').mockResolvedValue({
    items: [],
    total: 0,
    page: 1,
    size: 200,
  })
  const wrapper = mount(MetricPanel, {
    props: {
      modelValue: [],
      disabled: false,
      apiSources: [
        {
          code: 'energy',
          name: '能耗',
          connection: 'ems',
          path: '/monthly',
          columns: [{ key: 'value', name: '电量', pointer: '/value' }],
        },
      ],
    },
  })
  await flushPromises()
  await openMetricForm(wrapper)
  setMetricSelect(wrapper, '数据来源', 'api:energy')
  await flushPromises()
  setMetricSelect(wrapper, '数据字段', 'value')
  setMetricSelect(wrapper, '取数方式', 'sum')
  setMetricInput(wrapper, '指标名称', '用电量')
  setMetricInput(wrapper, '单位（可选）', 'kWh')
  await wrapper
    .findAllComponents(DtButton)
    .find((button) => button.text() === '确认添加')
    ?.trigger('click')
  const metrics = [
    {
      name: '用电量',
      table: 'api:energy',
      key: 'value',
      mode: 'window_agg',
      agg: 'sum',
      offset: 0,
      expr: null,
      unit: 'kWh',
      window: null,
      anchor: 'period',
    },
  ]
  expect(wrapper.emitted('update:modelValue')?.[0]?.[0]).toEqual(metrics)
  await wrapper.setProps({
    modelValue: metrics.map((metric) => ({
      ...metric,
      mode: 'window_agg',
      agg: 'sum',
      anchor: 'period',
    })),
  })
  await wrapper.get('[aria-label="编辑指标 用电量"]').trigger('click')
  await wrapper
    .findAllComponents(DtButton)
    .find((button) => button.text() === '取消编辑')
    ?.trigger('click')
  expect(
    wrapper
      .findAllComponents(DtButton)
      .some((button) => button.text() === '保存指标修改'),
  ).toBe(false)
  await wrapper
    .findAllComponents(DtButton)
    .find((button) => button.text() === '插入')
    ?.trigger('click')
  expect(wrapper.emitted('insert')?.[0]?.[0]).toBe('{用电量}')
  await wrapper.get('[aria-label="移除指标 用电量"]').trigger('click')
  expect(wrapper.emitted('update:modelValue')?.[1]?.[0]).toEqual([])
  wrapper.unmount()
})

/** 验证页面设置输入非法数字时在弹窗内拦截提交。 */
it('⚠ 页面设置的数字不合法时拦在弹窗里，不发出去', async () => {
  const wrapper = mount(PageDialog, {
    props: { modelValue: false, page: {} },
    global: { stubs: { teleport: true } },
  })
  await wrapper.setProps({ modelValue: true })
  /**
   * 按标签查找页面设置弹窗中的输入框。
   * @param label 输入框标签文案。
   */
  const field = (label: string) =>
    wrapper
      .findAllComponents(DtInput)
      .find((input) => input.props('label') === label)
  field('上边距（厘米）')?.vm.$emit('update:modelValue', 'abc')
  field('正文字号（磅）')?.vm.$emit('update:modelValue', '')
  await flushPromises()
  await wrapper
    .findAllComponents(DtButton)
    .find((button) => button.text() === '应用')
    ?.trigger('click')
  expect(wrapper.emitted('save')).toBeUndefined()
  expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  expect(field('上边距（厘米）')?.props('error')).toBeTruthy()
  expect(field('正文字号（磅）')?.props('error')).toBeTruthy()
  wrapper.unmount()
})

/** 验证字号与边距超出服务端允许范围时在弹窗内拦截提交。 */
it('⚠ 字号与边距按服务端的范围拦：超出的值存模板时只会换来一句参数校验失败', async () => {
  const wrapper = mount(PageDialog, {
    props: { modelValue: false, page: {} },
    global: { stubs: { teleport: true } },
  })
  await wrapper.setProps({ modelValue: true })
  /**
   * 按标签查找页面设置弹窗中的输入框。
   * @param label 输入框标签文案。
   */
  const field = (label: string) =>
    wrapper
      .findAllComponents(DtInput)
      .find((input) => input.props('label') === label)
  field('上边距（厘米）')?.vm.$emit('update:modelValue', '15')
  field('正文字号（磅）')?.vm.$emit('update:modelValue', '100')
  await flushPromises()
  await wrapper
    .findAllComponents(DtButton)
    .find((button) => button.text() === '应用')
    ?.trigger('click')
  expect(wrapper.emitted('save')).toBeUndefined()
  expect(field('上边距（厘米）')?.props('error')).toContain('0～10')
  expect(field('正文字号（磅）')?.props('error')).toContain('6～72')
  wrapper.unmount()
})

/** 验证自定义纸张在弹窗纸张选项中如实回显。 */
it('工具栏设过自定义纸张时，纸张一栏照实显示「自定义」', async () => {
  const wrapper = mount(PageDialog, {
    props: { modelValue: false, page: { size: 'custom' } },
    global: { stubs: { teleport: true } },
  })
  await wrapper.setProps({ modelValue: true })
  await flushPromises()
  const paper = wrapper
    .findAllComponents(DtSelect)
    .find((select) => select.props('label') === '纸张')
  const options: unknown = paper?.props('options')
  expect(JSON.stringify(options)).toContain('custom')
  expect(paper?.props('modelValue')).toBe('custom')
  wrapper.unmount()
})

/** 指标面板复位与列表说明测试集。 */
describe('指标面板的复位与说明', () => {
  const apiSource = {
    code: 'energy',
    name: '能管接口',
    connection: 'ems',
    method: 'GET' as const,
    path: '/monthly',
    query: {},
    columns: [{ key: 'value', name: '用电量', pointer: '/value' }],
    offset: 0,
  }
  const apiMetric = {
    name: '用电环比',
    table: 'api:energy',
    key: 'value',
    mode: 'expr' as const,
    expr: '{a}-{b}',
  }

  /** 验证取消编辑后再点添加指标时表单字段恢复初始值。 */
  it('⚠ 编辑过一条再点「添加指标」，来源、字段、方式、偏移都回到初值', async () => {
    vi.spyOn(dataset, 'listDatasetTables').mockResolvedValue({
      items: [],
      page: 1,
      size: 200,
      total: 0,
    })
    const wrapper = mount(MetricPanel, {
      props: {
        modelValue: [{ ...apiMetric, mode: 'latest' as const, offset: -1 }],
        disabled: false,
        apiSources: [apiSource],
      },
    })
    await flushPromises()
    await wrapper
      .findAllComponents(DtIconButton)
      .find((button) => button.props('label') === '编辑指标 用电环比')
      ?.find('button')
      .trigger('click')
    await flushPromises()
    expect(
      wrapper
        .findAllComponents(DtSelect)
        .find((item) => item.props('label') === '数据来源')
        ?.props('modelValue'),
    ).toBe('api:energy')
    await wrapper
      .findAllComponents(DtButton)
      .find((button) => button.text() === '取消编辑')
      ?.trigger('click')
    await openMetricForm(wrapper)
    await flushPromises()
    /**
     * 按标签查找指标面板中的下拉框。
     * @param label 下拉框标签文案。
     */
    const select = (label: string) =>
      wrapper
        .findAllComponents(DtSelect)
        .find((item) => item.props('label') === label)
    expect(select('取数方式')?.props('modelValue')).toBe('window_agg')
    expect(select('数据来源')?.props('modelValue')).toBe('')
    expect(select('数据字段')?.props('modelValue')).toBe('')
    expect(
      wrapper
        .findAllComponents(DtInput)
        .find((item) => item.props('label') === '报告期偏移')
        ?.props('modelValue'),
    ).toBe('0')
    wrapper.unmount()
  })

  /** 验证指标列表展示报告期偏移与单位信息。 */
  it('列表里说出报告期偏移与单位，本期与上期不再读成同一条', async () => {
    vi.spyOn(dataset, 'listDatasetTables').mockResolvedValue({
      items: [],
      page: 1,
      size: 200,
      total: 0,
    })
    const wrapper = mount(MetricPanel, {
      props: {
        modelValue: [
          { name: '本期电', table: 'ledger', key: 'value', unit: 'kWh' },
          {
            name: '上期电',
            table: 'ledger',
            key: 'value',
            offset: -1,
            unit: 'kWh',
          },
        ],
        disabled: false,
        apiSources: [apiSource],
      },
    })
    await flushPromises()
    expect(wrapper.text()).toContain('本期 · kWh')
    expect(wrapper.text()).toContain('上期 · kWh')
    wrapper.unmount()
  })
})

/** 验证自定义纸张、动态占位符、清空水印及边距溢出拦截。 */
it('页面设置支持自定义纸张、页眉页脚动态占位符、清空水印与边距溢出拦截', async () => {
  const wrapper = mount(PageDialog, {
    props: {
      modelValue: false,
      page: { watermark: { text: '旧水印', font_size_pt: 32, rotation: -30 } },
    },
    global: { stubs: { teleport: true } },
  })
  await wrapper.setProps({ modelValue: true })
  await flushPromises()
  /**
   * 按标签查找页面设置弹窗中的输入框。
   * @param label 输入框标签文案。
   */
  const field = (label: string) =>
    wrapper
      .findAllComponents(DtInput)
      .find((input) => input.props('label') === label)
  wrapper
    .findAllComponents(DtSelect)
    .find((select) => select.props('label') === '纸张')
    ?.vm.$emit('update:modelValue', 'custom')
  await flushPromises()
  field('自定义宽度（厘米）')?.vm.$emit('update:modelValue', '12')
  field('自定义高度（厘米）')?.vm.$emit('update:modelValue', '20')
  field('左边距（厘米）')?.vm.$emit('update:modelValue', '8')
  field('右边距（厘米）')?.vm.$emit('update:modelValue', '8')
  await flushPromises()
  await wrapper
    .findAllComponents(DtButton)
    .find((button) => button.text() === '应用')
    ?.trigger('click')
  expect(wrapper.emitted('save')).toBeUndefined()
  expect(wrapper.text()).toContain('边距')

  field('左边距（厘米）')?.vm.$emit('update:modelValue', '2')
  field('右边距（厘米）')?.vm.$emit('update:modelValue', '2')
  field('水印文字')?.vm.$emit('update:modelValue', '')
  const tokenBtns = wrapper
    .findAllComponents(DtButton)
    .filter((button) => button.text().includes('+ 报告期'))
  await tokenBtns[0]?.trigger('click')
  await tokenBtns[1]?.trigger('click')
  await flushPromises()
  await wrapper
    .findAllComponents(DtButton)
    .find((button) => button.text() === '应用')
    ?.trigger('click')
  expect(wrapper.emitted('save')?.[0]?.[0]).toEqual(
    expect.objectContaining({
      size: 'custom',
      width_cm: 12,
      height_cm: 20,
      header: '{{period}}',
      footer: '{{period}}',
      watermark: null,
    }),
  )
  wrapper.unmount()
})

/** 验证采集数据源选择以及台账取数窗口与锚点校验。 */
it('指标表单支持采集数据源及台账取数窗口与锚点校验', async () => {
  vi.spyOn(dataset, 'listDatasetTables').mockResolvedValue({
    items: [
      {
        id: 't1',
        code: 'energy',
        name: '能耗台账',
        description: null,
        collect_mode: 'aggregate',
        collect_interval_ms: 300_000,
        retention_days: null,
        last_collected_ts: null,
        is_enabled: true,
        column_count: 1,
        created_at: '2026-09-01T00:00:00Z',
        updated_at: '2026-09-01T00:00:00Z',
      },
    ],
    total: 1,
    page: 1,
    size: 200,
  })
  vi.spyOn(dataset, 'listDatasetColumns').mockResolvedValue([
    {
      id: 'c1',
      table_id: 't1',
      key: 'kwh',
      name: '电量',
      unit: 'kWh',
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
      created_at: '2026-09-01T00:00:00Z',
      updated_at: '2026-09-01T00:00:00Z',
    },
  ])
  const wrapper = mount(MetricPanel, {
    props: {
      modelValue: [],
      disabled: false,
      collectSources: [
        {
          code: 'live_meter',
          name: '实时电表',
          mode: 'live',
          points: [
            { node_key: 's1:p1', key: 'power', name: '总功率', unit: 'kW' },
          ],
        },
      ],
    },
    global: { stubs: { teleport: true } },
  })
  await flushPromises()
  await openMetricForm(wrapper)
  setMetricSelect(wrapper, '数据来源', 'collect:live_meter')
  await flushPromises()
  expect(wrapper.text()).toContain('采集来源的实时/归档模式')
  setMetricSelect(wrapper, '数据字段', 'power')
  setMetricInput(wrapper, '指标名称', '实时总功率')
  await wrapper
    .findAllComponents(DtButton)
    .find((button) => button.text() === '确认添加')
    ?.trigger('click')
  expect(wrapper.emitted('update:modelValue')?.[0]?.[0]).toEqual([
    expect.objectContaining({
      name: '实时总功率',
      table: 'collect:live_meter',
      key: 'power',
    }),
  ])

  await openMetricForm(wrapper)
  setMetricSelect(wrapper, '数据来源', 't1')
  await flushPromises()
  setMetricSelect(wrapper, '数据字段', 'kwh')
  setMetricSelect(wrapper, '取数方式', 'at_bucket')
  setMetricInput(wrapper, '指标名称', '末日用电')
  await wrapper
    .findAllComponents(DtButton)
    .find((button) => button.text() === '确认添加')
    ?.trigger('click')
  expect(wrapper.text()).toContain('必须填写取数窗口')
  setMetricInput(wrapper, '取数窗口（可选）', '7d')
  setMetricSelect(wrapper, '时间锚点', 'latest')
  await wrapper
    .findAllComponents(DtButton)
    .find((button) => button.text() === '确认添加')
    ?.trigger('click')
  expect(wrapper.emitted('update:modelValue')?.[1]?.[0]).toEqual([
    expect.objectContaining({
      name: '末日用电',
      mode: 'at_bucket',
      window: '7d',
      anchor: 'latest',
    }),
  ])
  wrapper.unmount()
})

/** 验证新建报告模板弹窗点击取消后发出关闭事件。 */
it('新建报告模板弹窗提供取消按钮并关闭弹窗', async () => {
  const wrapper = mount(CreateTemplateDialog, {
    props: { modelValue: true },
    global: { stubs: { teleport: true } },
  })
  const cancel = wrapper
    .findAllComponents(DtButton)
    .find((button) => button.text() === '取消')
  expect(cancel?.exists()).toBe(true)
  expect(cancel?.props('variant')).toBe('ghost')
  expect(cancel?.props('intent')).toBe('neutral')
  await cancel?.trigger('click')
  expect(wrapper.emitted('update:modelValue')).toContainEqual([false])
  wrapper.unmount()
})
