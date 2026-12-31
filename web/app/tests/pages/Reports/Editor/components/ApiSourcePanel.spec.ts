/** @fileoverview API 来源配置、复制、引用保护和连接目录错误表现。 */
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { DtButton, DtInput, DtModal, DtSelect, DtTextarea } from '@dt/ui'
import type { ReportApiProbe } from '@dt/contracts'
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
/**
 * 挂载 API 数据源配置面板。
 * @param sources 初始 API 数据源列表。
 * @param teleport 是否启用弹窗 teleport 存根。
 */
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
/** 验证配置来源后保留报告期参数并支持复制独立来源。 */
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
/** 验证被引用的数据源禁止删除而未引用来源可删除。 */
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
/**
 * 获取面板中的所有输入控件。
 * @param wrapper 组件测试包装器。
 */
function sourceInputs(wrapper: ReturnType<typeof setup>) {
  return wrapper.findAllComponents(DtInput)
}
/**
 * 填写新建来源的基础输入字段。
 * @param inputs 输入控件列表。
 */
function fillSourceInputs(inputs: ReturnType<typeof sourceInputs>): void {
  const values: Record<string, string> = {
    来源名称: '接口',
    来源编码: 'energy',
    'API 相对路径': '/monthly',
  }
  fillInputs(inputs, values)
}
/**
 * 按标签名批量更新输入控件的值。
 * @param inputs 输入控件列表。
 * @param values 标签名到输入值的映射。
 */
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
/** 验证新建来源的编码与 JSON 校验及 POST 请求体保存。 */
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
/** 验证只读状态下隐藏所有配置写入入口。 */
it('只读状态没有任何配置写入入口', async () => {
  const wrapper = setup()
  await wrapper.setProps({ disabled: true })
  expect(wrapper.findAllComponents(DtButton)).toHaveLength(0)
  expect(api.reportApiConnections).not.toHaveBeenCalled()
  wrapper.unmount()
})

/** 验证映射字段、报告期参数修改与连接目录失败重试。 */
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

/**
 * 按文本查找按钮组件。
 * @param wrapper 组件测试包装器。
 * @param text 按钮文本。
 */
function button(wrapper: ReturnType<typeof setup>, text: string) {
  return wrapper
    .findAllComponents(DtButton)
    .find((item) => item.text() === text)
}
/**
 * 按标签查找多行文本输入组件。
 * @param wrapper 组件测试包装器。
 * @param label 输入框标签。
 */
function textarea(wrapper: ReturnType<typeof setup>, label: string) {
  return wrapper
    .findAllComponents(DtTextarea)
    .find((item) => item.props('label') === label)
}
/** 验证日期参数按请求方式写入查询参数或请求体。 */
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
/** 验证列表响应按样例生成字段并保存响应形状。 */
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
/** 验证列表来源一键生成指标及重复生成提示。 */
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
/** 验证行对象与列表来源均支持一键生成指标。 */
it('行对象与列表来源均支持一键生成指标', () => {
  expect(button(setup(), '生成指标')).toBeDefined()
})
/** 验证报告期偏移支持逐字输入负数并保存为整数。 */
it('⚠ 报告期偏移能逐字敲出负数，应用后存成整数', async () => {
  const wrapper = setup()
  await wrapper
    .findAllComponents(DtButton)
    .find((button) => button.text() === '配置')
    ?.trigger('click')
  await flushPromises()
  /** 查找报告期偏移输入控件。 */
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
/** 验证非法报告期偏移被拦截并提示允许范围。 */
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

/** 验证测试接口自动识别字段、错误提示与打开连接管理。 */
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

/** 验证报告期变量示例格式与十个来源上限守卫。 */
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
  copyButtons[0]?.vm.$emit('click', new MouseEvent('click'))
  await flushPromises()
  expect(wrapper.text()).toContain('最多只能配置 10 个 API 数据源')

  await button(wrapper, '配置')?.trigger('click')
  await flushPromises()
  expect(wrapper.text()).toContain('{{period}}')
  expect(wrapper.text()).toContain('{{month-1}}')
  expect(wrapper.text()).not.toContain('{{ month - 1 }}')
  wrapper.unmount()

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

/** 创建可手动控制的异步结果句柄。 */
function deferred<T>() {
  /** 占位成功回调。 */
  let resolve: (value: T) => void = () => undefined
  /** 占位失败回调。 */
  let reject: (reason?: unknown) => void = () => undefined
  const promise = new Promise<T>((ok, fail) => {
    resolve = ok
    reject = fail
  })
  return { promise, resolve, reject }
}

/** 验证关闭弹窗或切换数据源时中止在途探针，避免覆盖另一来源配置与锁死按钮。 */
it('关闭弹窗并切换数据源时中止在途探针，不覆盖目标来源字段也不锁死保存按钮', async () => {
  const sourceA: ApiSource = {
    ...source,
    code: 'source_a',
    name: '来源A',
    rows_pointer: '/orig_a',
    row_shape: 'auto',
    time_pointer: '/ts_a',
    columns: [
      { key: 'col_a', name: '字段A', pointer: '/a', data_type: 'number' },
    ],
  }
  const sourceB: ApiSource = {
    ...source,
    code: 'source_b',
    name: '来源B',
    rows_pointer: '/orig_b',
    row_shape: 'auto',
    time_pointer: '/ts_b',
    columns: [
      { key: 'col_b', name: '字段B', pointer: '/b', data_type: 'number' },
    ],
  }
  let signalA: AbortSignal | undefined
  const pendingProbe = deferred<ReportApiProbe>()
  vi.spyOn(api, 'probeReportApiSource').mockImplementation((_req, signal) => {
    signalA = signal
    return pendingProbe.promise
  })

  const wrapper = setup([sourceA, sourceB], true)
  /** 查找当前渲染的所有配置按钮。 */
  const configButtons = () =>
    wrapper.findAllComponents(DtButton).filter((item) => item.text() === '配置')

  await configButtons()[0]?.trigger('click')
  await flushPromises()
  await button(wrapper, '测试接口并自动识别字段')?.trigger('click')
  await flushPromises()
  expect(signalA?.aborted).toBe(false)

  wrapper.findComponent(DtModal).vm.$emit('update:modelValue', false)
  await flushPromises()
  expect(signalA?.aborted).toBe(true)

  await configButtons()[1]?.trigger('click')
  await flushPromises()
  expect(button(wrapper, '应用数据源')?.props('disabled')).toBe(false)
  expect(button(wrapper, '测试接口并自动识别字段')?.props('loading')).toBe(
    false,
  )

  pendingProbe.resolve({
    http_status: 200,
    duration_ms: 88,
    detected_rows_pointer: '/from_a',
    detected_row_shape: 'single',
    row_count: 9,
    suggested_time_pointer: '/a_time',
    suggested_columns: [
      { key: 'leaked_a', name: '泄露A', pointer: '/leaked', data_type: 'text' },
    ],
    sample_rows: [],
    sample_json_preview: '{}',
  })
  await flushPromises()

  /**
   * 按标签读取弹窗输入框的当前值。
   * @param label 输入框标签。
   */
  const inputValue = (label: string) =>
    sourceInputs(wrapper)
      .find((input) => input.props('label') === label)
      ?.props('modelValue')
  expect(inputValue('数据位置（JSON Pointer）')).toBe('/orig_b')
  expect(inputValue('时间字段（可选）')).toBe('/ts_b')
  expect(inputValue('字段编码')).toBe('col_b')
  expect(wrapper.text()).not.toContain('识别到 9 行')

  await button(wrapper, '应用数据源')?.trigger('click')
  expect(wrapper.emitted('update:modelValue')?.[0]?.[0]).toEqual([
    sourceA,
    expect.objectContaining({
      code: 'source_b',
      rows_pointer: '/orig_b',
      row_shape: 'auto',
      time_pointer: '/ts_b',
      columns: [
        { key: 'col_b', name: '字段B', pointer: '/b', data_type: 'number' },
      ],
    }),
  ])
  wrapper.unmount()
})

/** 验证关闭弹窗时中止在途连接目录与迟到探针失败不会污染下一次打开。 */
it('关闭弹窗会中止在途连接目录请求且迟到的探针异常不污染新来源弹窗', async () => {
  const sourceA: ApiSource = { ...source, code: 'source_a', name: '来源A' }
  const sourceB: ApiSource = { ...source, code: 'source_b', name: '来源B' }
  const pendingConn = deferred<{ code: string; name: string }[]>()
  let connSignal: AbortSignal | undefined
  const connSpy = vi
    .spyOn(api, 'reportApiConnections')
    .mockImplementationOnce((signal) => {
      connSignal = signal
      return pendingConn.promise
    })
    .mockResolvedValue([{ code: 'ems', name: '能管接口' }])
  const pendingProbe = deferred<ReportApiProbe>()
  vi.spyOn(api, 'probeReportApiSource').mockReturnValueOnce(
    pendingProbe.promise,
  )

  const wrapper = mount(ApiSourcePanel, {
    props: {
      modelValue: [sourceA, sourceB],
      metrics: [],
      document: { type: 'doc' },
      disabled: false,
    },
    global: { stubs: { teleport: true } },
  })
  /** 查找当前渲染的所有配置按钮。 */
  const configButtons = () =>
    wrapper.findAllComponents(DtButton).filter((item) => item.text() === '配置')

  await configButtons()[0]?.trigger('click')
  await flushPromises()
  expect(connSignal?.aborted).toBe(false)
  wrapper.findComponent(DtModal).vm.$emit('update:modelValue', false)
  await flushPromises()
  expect(connSignal?.aborted).toBe(true)

  await configButtons()[0]?.trigger('click')
  await flushPromises()
  expect(connSpy).toHaveBeenCalledTimes(2)
  expect(button(wrapper, '应用数据源')?.props('disabled')).toBe(false)

  await button(wrapper, '测试接口并自动识别字段')?.trigger('click')
  await flushPromises()
  wrapper.findComponent(DtModal).vm.$emit('update:modelValue', false)
  await flushPromises()
  await configButtons()[1]?.trigger('click')
  await flushPromises()

  pendingProbe.reject(new Error('A 失败'))
  await flushPromises()
  expect(wrapper.text()).not.toContain('请求失败')
  expect(wrapper.text()).not.toContain('A 失败')
  wrapper.unmount()
})
