/** @fileoverview API 来源配置、复制、引用保护和连接目录错误表现。 */
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { DtButton, DtInput, DtSelect, DtTextarea } from '@dt/ui'
import * as api from '@/api/reports'
import ApiSourcePanel from '@/pages/Reports/Editor/components/ApiSourcePanel.vue'
import type { ApiSource } from '@/pages/Reports/Editor/scripts/apiSourceForm'

const source: ApiSource = {
  code: 'energy',
  name: '能耗',
  connection: 'ems',
  method: 'GET',
  path: '/monthly',
  query: { start: '{{start}}' },
  columns: [{ key: 'value', name: '用电量', pointer: '/value' }],
  offset: 0,
}
afterEach(() => vi.restoreAllMocks())
function setup(sources: ApiSource[] = [source], teleport = true) {
  vi.spyOn(api, 'reportApiConnections').mockResolvedValue([
    { code: 'ems', name: '能管接口' },
  ])
  return mount(ApiSourcePanel, {
    props: {
      modelValue: sources,
      metrics: [],
      document: { type: 'doc' },
      disabled: false,
    },
    global: { stubs: { teleport } },
  })
}
it('配置后保留报告期参数并可复制独立来源', async () => {
  const wrapper = setup()
  expect(api.reportApiConnections).not.toHaveBeenCalled()
  await wrapper
    .findAllComponents(DtButton)
    .find((button) => button.text() === '配置')
    ?.trigger('click')
  await flushPromises()
  expect(api.reportApiConnections).toHaveBeenCalled()
  wrapper
    .findAllComponents(DtInput)
    .find((input) => input.props('label') === '来源名称')
    ?.vm.$emit('update:modelValue', '新能耗')
  await wrapper
    .findAllComponents(DtButton)
    .find((button) => button.text() === '应用数据源')
    ?.trigger('click')
  expect(wrapper.emitted('update:modelValue')?.[0]?.[0]).toEqual([
    expect.objectContaining({
      code: 'energy',
      name: '新能耗',
      query: { start: '{{start}}' },
    }),
  ])
  await wrapper
    .findAllComponents(DtButton)
    .find((button) => button.text() === '复制')
    ?.trigger('click')
  await flushPromises()
  await wrapper
    .findAllComponents(DtButton)
    .find((button) => button.text() === '应用数据源')
    ?.trigger('click')
  expect(wrapper.emitted('update:modelValue')?.[1]?.[0]).toEqual([
    source,
    expect.objectContaining({ code: 'energy_copy' }),
  ])
  wrapper.unmount()
})
it('被指标引用的数据源不能删除，未引用来源可删除', async () => {
  const wrapper = setup()
  await wrapper.setProps({
    metrics: [{ name: '指标', table: 'api:energy', key: 'value' }],
  })
  await wrapper.get('[aria-label="删除 API 来源 能耗"]').trigger('click')
  expect(wrapper.text()).toContain('仍被指标或正文引用')
  expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  await wrapper.setProps({ metrics: [] })
  await wrapper.get('[aria-label="删除 API 来源 能耗"]').trigger('click')
  expect(wrapper.emitted('update:modelValue')?.[0]?.[0]).toEqual([])
  wrapper.unmount()
})
function sourceInputs(wrapper: ReturnType<typeof setup>) {
  return wrapper.findAllComponents(DtInput)
}
function fillSourceInputs(inputs: ReturnType<typeof sourceInputs>): void {
  const values: Record<string, string> = {
    来源名称: '接口',
    来源编码: 'energy',
    'API 相对路径': '/monthly',
  }
  fillInputs(inputs, values)
}
function fillInputs(
  inputs: ReturnType<typeof sourceInputs>,
  values: Record<string, string>,
): void {
  for (const input of inputs) {
    const label: unknown = input.props('label')
    const value = typeof label === 'string' ? values[label] : undefined
    if (value !== undefined) input.vm.$emit('update:modelValue', value)
  }
}
it('新建来源校验编码和 JSON，POST 请求体进入模板', async () => {
  const wrapper = setup([])
  await wrapper
    .findAllComponents(DtButton)
    .find((button) => button.text() === '添加 API 数据源')
    ?.trigger('click')
  await flushPromises()
  fillSourceInputs(sourceInputs(wrapper))
  wrapper
    .findAllComponents(DtSelect)
    .find((select) => select.props('label') === '已授权连接')
    ?.vm.$emit('update:modelValue', 'ems')
  wrapper
    .findAllComponents(DtSelect)
    .find((select) => select.props('label') === '请求方式')
    ?.vm.$emit('update:modelValue', 'POST')
  await flushPromises()
  wrapper
    .findAllComponents(DtTextarea)
    .find((input) => input.props('label') === '请求体（JSON 对象）')
    ?.vm.$emit('update:modelValue', '{')
  await wrapper
    .findAllComponents(DtButton)
    .find((button) => button.text() === '应用数据源')
    ?.trigger('click')
  expect(wrapper.text()).toContain('请求体必须为有效的 JSON 对象')
  wrapper
    .findAllComponents(DtTextarea)
    .find((input) => input.props('label') === '请求体（JSON 对象）')
    ?.vm.$emit('update:modelValue', '{"period":"{{period}}"}')
  await wrapper
    .findAllComponents(DtButton)
    .find((button) => button.text() === '应用数据源')
    ?.trigger('click')
  expect(wrapper.emitted('update:modelValue')?.[0]?.[0]).toEqual([
    expect.objectContaining({ method: 'POST', body: { period: '{{period}}' } }),
  ])
  wrapper.unmount()
})
it('只读状态没有任何配置写入入口', async () => {
  const wrapper = setup()
  await wrapper.setProps({ disabled: true })
  expect(wrapper.findAllComponents(DtButton)).toHaveLength(0)
  expect(api.reportApiConnections).not.toHaveBeenCalled()
  wrapper.unmount()
})

it('映射字段和报告期参数可修改，连接错误能原位重试', async () => {
  const wrapper = setup()
  vi.mocked(api.reportApiConnections).mockRejectedValueOnce(new Error('离线'))
  await wrapper
    .findAllComponents(DtButton)
    .find((button) => button.text() === '配置')
    ?.trigger('click')
  await flushPromises()
  expect(wrapper.text()).toContain('请求失败，请重试')
  await wrapper
    .findAllComponents(DtButton)
    .find((button) => button.text() === '刷新目录')
    ?.trigger('click')
  await flushPromises()
  fillInputs(sourceInputs(wrapper), {
    报告期偏移: '-1',
    '数据位置（JSON Pointer）': '/data',
    '时间字段（可选）': '/time',
    字段名称: '设备名称',
    字段编码: 'label',
    '字段位置（JSON Pointer）': '/label',
  })
  wrapper
    .findAllComponents(DtTextarea)
    .find((input) => input.props('label') === '查询参数（JSON 对象）')
    ?.vm.$emit('update:modelValue', '{"period":"{{period}}"}')
  wrapper
    .findAllComponents(DtSelect)
    .find((select) => select.props('label') === '数据类型')
    ?.vm.$emit('update:modelValue', 'text')
  await wrapper
    .findAllComponents(DtButton)
    .find((button) => button.text() === '添加映射字段')
    ?.trigger('click')
  await flushPromises()
  await wrapper
    .findAllComponents(DtButton)
    .filter((button) => button.text() === '移除字段')
    .at(-1)
    ?.trigger('click')
  await wrapper
    .findAllComponents(DtButton)
    .find((button) => button.text() === '应用数据源')
    ?.trigger('click')
  expect(wrapper.emitted('update:modelValue')?.[0]?.[0]).toEqual([
    expect.objectContaining({
      offset: -1,
      rows_pointer: '/data',
      time_pointer: '/time',
      columns: [
        {
          key: 'label',
          name: '设备名称',
          pointer: '/label',
          data_type: 'text',
        },
      ],
    }),
  ])
  wrapper.unmount()
})

function button(wrapper: ReturnType<typeof setup>, text: string) {
  return wrapper
    .findAllComponents(DtButton)
    .find((item) => item.text() === text)
}
function textarea(wrapper: ReturnType<typeof setup>, label: string) {
  return wrapper
    .findAllComponents(DtTextarea)
    .find((item) => item.props('label') === label)
}
it('日期参数写入查询参数，POST 时写入请求体', async () => {
  const wrapper = setup([source], false)
  await button(wrapper, '配置')?.trigger('click')
  await flushPromises()
  const inputs = wrapper.findAllComponents(DtInput)
  inputs
    .find((item) => item.props('label') === '参数名')
    ?.vm.$emit('update:modelValue', 'last_month')
  inputs
    .find((item) => item.props('label') === '偏移量')
    ?.vm.$emit('update:modelValue', '-1')
  await flushPromises()
  await button(wrapper, '加入参数')?.trigger('click')
  await flushPromises()
  expect(
    textarea(wrapper, '查询参数（JSON 对象）')?.props('modelValue'),
  ).toContain('"last_month": "{{month-1}}"')
  wrapper
    .findAllComponents(DtSelect)
    .find((item) => item.props('label') === '请求方式')
    ?.vm.$emit('update:modelValue', 'POST')
  await flushPromises()
  wrapper
    .findAllComponents(DtInput)
    .find((item) => item.props('label') === '参数名')
    ?.vm.$emit('update:modelValue', 'year')
  await flushPromises()
  await button(wrapper, '加入参数')?.trigger('click')
  await flushPromises()
  expect(
    textarea(wrapper, '请求体（JSON 对象）')?.props('modelValue'),
  ).toContain('"year": "{{month-1}}"')
})
it('列表响应按样例生成字段并保存响应形状', async () => {
  const wrapper = setup()
  await button(wrapper, '配置')?.trigger('click')
  await flushPromises()
  wrapper
    .findAllComponents(DtSelect)
    .find((item) => item.props('label') === '响应数据布局')
    ?.vm.$emit('update:modelValue', 'single')
  await flushPromises()
  textarea(wrapper, '响应样例')?.vm.$emit(
    'update:modelValue',
    '["1.2", "2026年11月"]',
  )
  await flushPromises()
  await button(wrapper, '按样例生成字段')?.trigger('click')
  await flushPromises()
  await button(wrapper, '应用数据源')?.trigger('click')
  const [[saved]] = wrapper.emitted('update:modelValue') as [[ApiSource[]]]
  expect(saved[0]).toMatchObject({ row_shape: 'single' })
  expect(saved[0]?.columns).toEqual([
    { key: 'item_1', name: '第1项', pointer: '/0', data_type: 'number' },
    { key: 'item_2', name: '第2项', pointer: '/1', data_type: 'text' },
  ])
})
it('列表来源一键生成指标，没有新指标时给出提示', async () => {
  const list: ApiSource = { ...source, row_shape: 'single' }
  const wrapper = setup([list])
  await button(wrapper, '生成指标')?.trigger('click')
  expect(wrapper.emitted('create-metrics')).toEqual([
    [
      [
        {
          name: '能耗_用电量',
          table: 'api:energy',
          key: 'value',
          mode: 'latest',
          offset: 0,
        },
      ],
    ],
  ])
  await wrapper.setProps({
    metrics: [{ name: '能耗_用电量', table: 'api:energy', key: 'value' }],
  })
  await button(wrapper, '生成指标')?.trigger('click')
  expect(wrapper.text()).toContain('字段都已有指标')
  expect(wrapper.emitted('create-metrics')).toHaveLength(1)
})
it('行对象与列表来源均支持一键生成指标', () => {
  expect(button(setup(), '生成指标')).toBeDefined()
})
it('⚠ 报告期偏移能逐字敲出负数，应用后存成整数', async () => {
  const wrapper = setup()
  await wrapper
    .findAllComponents(DtButton)
    .find((button) => button.text() === '配置')
    ?.trigger('click')
  await flushPromises()
  const offset = () =>
    wrapper
      .findAllComponents(DtInput)
      .find((input) => input.props('label') === '报告期偏移')
  offset()?.vm.$emit('update:modelValue', '-')
  await flushPromises()
  expect(offset()?.props('modelValue')).toBe('-')
  offset()?.vm.$emit('update:modelValue', '-1')
  await flushPromises()
  await wrapper
    .findAllComponents(DtButton)
    .find((button) => button.text() === '应用数据源')
    ?.trigger('click')
  expect(wrapper.emitted('update:modelValue')?.[0]?.[0]).toEqual([
    expect.objectContaining({ code: 'energy', offset: -1 }),
  ])
  wrapper.unmount()
})
it('报告期偏移不是整数时拦下并说清范围', async () => {
  const wrapper = setup()
  await wrapper
    .findAllComponents(DtButton)
    .find((button) => button.text() === '配置')
    ?.trigger('click')
  await flushPromises()
  wrapper
    .findAllComponents(DtInput)
    .find((input) => input.props('label') === '报告期偏移')
    ?.vm.$emit('update:modelValue', '-')
  await wrapper
    .findAllComponents(DtButton)
    .find((button) => button.text() === '应用数据源')
    ?.trigger('click')
  expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  expect(wrapper.text()).toContain('-120 到 120 的整数')
  wrapper.unmount()
})

it('一键测试接口可自动填充路径、时间与推荐字段，并支持错误提示与打开连接管理', async () => {
  const probe = vi.spyOn(api, 'probeReportApiSource').mockResolvedValueOnce({
    http_status: 200,
    duration_ms: 42,
    detected_rows_pointer: '/data/records',
    detected_row_shape: 'auto',
    row_count: 12,
    suggested_time_pointer: '/ts',
    suggested_columns: [
      { key: 'kwh', name: '电量', pointer: '/kwh', data_type: 'number' },
      { key: 'shop', name: '车间', pointer: '/shop', data_type: 'text' },
    ],
    sample_rows: [{ ts: '2026-08-01', kwh: '12.5', shop: 'A' }],
    sample_json_preview: '{"data":{"records":[]}}',
  })
  vi.spyOn(api, 'listReportApiConnections').mockResolvedValue([])
  const wrapper = setup([source], true)
  await button(wrapper, '配置')?.trigger('click')
  await flushPromises()
  await button(wrapper, '测试接口并自动识别字段')?.trigger('click')
  await flushPromises()
  expect(probe).toHaveBeenCalledWith(
    expect.objectContaining({ connection: 'ems', path: '/monthly' }),
    expect.any(AbortSignal),
  )
  expect(wrapper.text()).toContain('HTTP 200')
  expect(wrapper.text()).toContain('12 行')
  expect(wrapper.text()).toContain('/data/records')

  wrapper
    .findAllComponents(DtSelect)
    .find((item) => item.props('label') === '时间窗口处理')
    ?.vm.$emit('update:modelValue', 'strict')
  await button(wrapper, '应用数据源')?.trigger('click')
  expect(wrapper.emitted('update:modelValue')?.[0]?.[0]).toEqual([
    expect.objectContaining({
      rows_pointer: '/data/records',
      time_pointer: '/ts',
      time_window_mode: 'strict',
      columns: expect.arrayContaining([
        expect.objectContaining({ key: 'kwh', pointer: '/kwh' }),
      ]),
    }),
  ])

  probe.mockRejectedValueOnce(new Error('目标接口不可达'))
  await button(wrapper, '配置')?.trigger('click')
  await flushPromises()
  await button(wrapper, '测试接口并自动识别字段')?.trigger('click')
  await flushPromises()
  expect(wrapper.text()).toContain('请求失败')

  await button(wrapper, '管理 HTTP 连接')?.trigger('click')
  await flushPromises()
  expect(api.listReportApiConnections).toHaveBeenCalled()
  wrapper.unmount()
})

it('报告期变量示例不含非法花括号空格且 10 个来源上限同时限制复制与保存（BUG-320/322）', async () => {
  const tenSources: ApiSource[] = Array.from({ length: 10 }, (_, index) => ({
    ...source,
    code: `src_${index}`,
    name: `来源 ${index}`,
  }))
  const wrapper = setup(tenSources, true)

  const copyButtons = wrapper
    .findAllComponents(DtButton)
    .filter((btn) => btn.text() === '复制')
  expect(copyButtons).toHaveLength(10)
  for (const btn of copyButtons) {
    expect(btn.props('disabled')).toBe(true)
  }
  expect(button(wrapper, '添加 API 数据源')?.props('disabled')).toBe(true)
  // 直接触发 open() 路径亦会被上限守卫拦截并展示提示
  copyButtons[0]?.vm.$emit('click', new MouseEvent('click'))
  await flushPromises()
  expect(wrapper.text()).toContain('最多只能配置 10 个 API 数据源')

  // 即使已达上限时点击“配置”仍可编辑现有来源，但打开后的提示文不含非法 {{ month - 1 }}
  await button(wrapper, '配置')?.trigger('click')
  await flushPromises()
  expect(wrapper.text()).toContain('{{period}}')
  expect(wrapper.text()).toContain('{{month-1}}')
  expect(wrapper.text()).not.toContain('{{ month - 1 }}')
  wrapper.unmount()

  // 竞态/外部增补导致打开新建弹窗后数量到达 10 时，save() 仍兜底拒绝超限新增
  const nineWrapper = setup(tenSources.slice(0, 9), true)
  await button(nineWrapper, '添加 API 数据源')?.trigger('click')
  await flushPromises()
  fillSourceInputs(sourceInputs(nineWrapper))
  nineWrapper
    .findAllComponents(DtSelect)
    .find((select) => select.props('label') === '已授权连接')
    ?.vm.$emit('update:modelValue', 'ems')
  await nineWrapper.setProps({ modelValue: tenSources })
  await button(nineWrapper, '应用数据源')?.trigger('click')
  expect(nineWrapper.emitted('update:modelValue')).toBeUndefined()
  expect(nineWrapper.text()).toContain('最多只能配置 10 个 API 数据源')
  nineWrapper.unmount()
})
