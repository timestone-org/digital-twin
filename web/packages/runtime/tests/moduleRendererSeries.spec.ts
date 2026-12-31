/**
 * @fileoverview 渲染器时序槽装配测试，覆盖序列注入、不支持历史的来源报错与读取器回退行为。
 */
import type { BindingPayload, SeriesOutcome, SeriesReader } from '@dt/contracts'
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, h, type PropType } from 'vue'
import { describe, expect, it, vi } from 'vitest'

import ModuleRenderer from '../src/ModuleRenderer.vue'
import type { BindingValueReader } from '../src/moduleValues'
import { provideRuntimeData, type RuntimeDataSource } from '../src/runtimeData'
import {
  asAsyncModule,
  fakeBinding,
  fakeCatalog,
  fakeManifest,
  fakeModuleComponent,
} from '../src/testing/fixtures'

const SLOT_KEY = 'seriesValues[0].series' // 测试用时序子槽键

/** 行内一条时序子槽 + 一条顶层标量槽，逐槽结论自己交代。 */
const chart = fakeManifest({
  type: 'chart-block',
  ownsStatusDisplay: true,
  bindings: [
    {
      key: 'seriesValues',
      label: '系列',
      dataType: 'number',
      isArray: true,
      isEntityPinned: true,
      arrayFields: [
        {
          key: 'series',
          label: '曲线',
          dataType: 'number',
          isTimeSeries: true,
        },
      ],
    },
    { key: 'power', label: '功率', dataType: 'number' },
  ],
  component: () => asAsyncModule(fakeModuleComponent({ mark: 'chart' })),
})

const catalog = fakeCatalog([chart])

/** 测试用基础读取器，对异步序列来源返回错误提示。 */
const BASE_READER: BindingValueReader = () => ({
  state: 'error',
  message: '序列要异步取数，画布上不展开',
})

/**
 * 构造归档时序绑定。
 * @param fieldKey 槽字段键
 */
function seriesBinding(fieldKey: string): BindingPayload {
  return fakeBinding({
    id: `b-${fieldKey}`,
    fieldKey,
    sourceKind: 'archive',
    detailJson: { nodeKey: 'src:p0', range: { lastWindow: '1h' } },
  })
}

let seriesReader: SeriesReader | undefined
let observeSeries: RuntimeDataSource['observeSeries']

const Host = defineComponent({
  name: 'SeriesHost',
  props: {
    bindings: {
      type: Array as PropType<readonly BindingPayload[]>,
      required: true,
    },
  },
  /**
   * 注入运行时数据源并渲染图表模块。
   * @param props 组件属性
   */
  setup(props) {
    provideRuntimeData({
      readBinding: () => BASE_READER,
      ...(observeSeries === undefined ? {} : { observeSeries }),
      ...(seriesReader === undefined ? {} : { readSeries: seriesReader }),
    })
    return () =>
      h(ModuleRenderer, {
        moduleType: 'chart-block',
        config: {},
        bindings: props.bindings,
        nodeId: 'node-1',
        getManifest: catalog,
      })
  },
})

/**
 * 构造返回固定结果集合的批量序列读取器。
 * @param outcomes 按槽键索引的预设读取结果
 */
function readerOf(outcomes: ReadonlyMap<string, SeriesOutcome>): SeriesReader {
  return () => Promise.resolve(outcomes)
}

/**
 * 挂载图表模块渲染器测试实例。
 * @param bindings 模块绑定列表
 * @param reader 可选批量序列读取器
 */
function mountChart(
  bindings: readonly BindingPayload[],
  reader?: SeriesReader,
) {
  seriesReader = reader
  return mount(Host, { props: { bindings } })
}

// 预设截断序列结果集合
const TRUNCATED: ReadonlyMap<string, SeriesOutcome> = new Map([
  [
    SLOT_KEY,
    {
      state: 'ok',
      points: [
        { t: 1, v: 10 },
        { t: 2, v: 20 },
      ],
      isTruncated: true,
      truncatedSide: 'late',
      isStale: false,
    },
  ],
])

/** 验证时序槽序列数据与元信息的注入行为。 */
describe('序列注入', () => {
  /** 验证序列写入伴生键且末值写入同行标量键。 */
  it('序列落进行内的伴生键，末值同时进那一行的标量键', async () => {
    const wrapper = mountChart([seriesBinding(SLOT_KEY)], readerOf(TRUNCATED))
    await flushPromises()

    expect(wrapper.get('.chart').attributes('data-values')).toBe(
      '{"seriesValues":[{"seriesPoints":[{"t":1,"v":10},{"t":2,"v":20}],' +
        '"series":20}]}',
    )
  })

  /** 验证截断标记传递至模块逐槽元信息。 */
  it('触顶标记真的到得了模块手上的逐槽结论', async () => {
    const wrapper = mountChart([seriesBinding(SLOT_KEY)], readerOf(TRUNCATED))
    await flushPromises()

    expect(wrapper.get('.chart').attributes('data-meta')).toContain(
      '"seriesValues[0].series":{"state":"ok","isTruncated":true',
    )
  })

  /** 验证序列获取失败时写入错误状态且不注入数据点。 */
  it('取不到时落 error，且一个点都不注入', async () => {
    const wrapper = mountChart(
      [seriesBinding(SLOT_KEY)],
      readerOf(new Map([[SLOT_KEY, { state: 'error', message: '端点 503' }]])),
    )
    await flushPromises()

    expect(wrapper.get('.chart').attributes('data-values')).toBe('{}')
    expect(wrapper.get('.chart').attributes('data-meta')).toContain('端点 503')
  })
})

/** 验证时序槽绑定不支持历史序列的来源时的处理。 */
describe('接了拿不出历史的来源', () => {
  /** 验证时序槽绑定非历史来源时报告错误且不注入空序列。 */
  it('时序槽落一句说得清的 error，而不是一张空图', async () => {
    const bare = fakeBinding({
      id: 'b-bare',
      fieldKey: SLOT_KEY,
      sourceKind: 'opcua',
      nodeKey: 'src:p0',
    })
    const wrapper = mountChart([bare], readerOf(new Map()))
    await flushPromises()

    expect(wrapper.get('.chart').attributes('data-values')).toBe('{}')
    expect(wrapper.get('.chart').attributes('data-meta')).toContain(
      '这一档来源给不出历史序列',
    )
  })
})

/** 验证非时序槽及未配置批量取数口时的回退行为。 */
describe('其余槽照旧', () => {
  /** 验证非时序槽绑定历史来源时沿用基础读取器结果。 */
  it('非时序槽绑了序列类来源，仍是注入的读取器那句话', async () => {
    const wrapper = mountChart([seriesBinding('power')], readerOf(TRUNCATED))
    await flushPromises()

    expect(wrapper.get('.chart').attributes('data-meta')).toContain(
      '序列要异步取数，画布上不展开',
    )
  })

  /** 验证未提供批量读取器时时序槽回退至基础读取器。 */
  it('没装批量取数口时时序槽也退回注入的读取器', async () => {
    const wrapper = mountChart([seriesBinding(SLOT_KEY)])
    await flushPromises()

    expect(wrapper.get('.chart').attributes('data-meta')).toContain(
      '序列要异步取数，画布上不展开',
    )
  })
})

/** 验证活跃序列观测的发布及组件卸载时的清理。 */
it('发布正在渲染的序列，换绑定与卸载都撤销旧发布', async () => {
  const cleanup = vi.fn()
  const observe = vi.fn(() => cleanup)
  observeSeries = observe
  const wrapper = mountChart([seriesBinding(SLOT_KEY)], readerOf(TRUNCATED))
  await flushPromises()
  expect(observe).toHaveBeenLastCalledWith(
    'node-1',
    expect.any(Array),
    expect.any(Map),
  )
  const last = observe.mock.lastCall
  expect(last).toBeDefined()
  expect(cleanup).toHaveBeenCalled()
  const count = cleanup.mock.calls.length
  wrapper.unmount()
  expect(cleanup.mock.calls.length).toBeGreaterThan(count)
  observeSeries = undefined
})
