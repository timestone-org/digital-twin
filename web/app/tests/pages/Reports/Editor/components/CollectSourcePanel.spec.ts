// @vitest-environment happy-dom
/** @fileoverview 采集数据来源面板：新建、选点、复制、批量生成指标、引用保护与删除。 */
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DtButton, DtInput, DtSelect } from '@dt/ui'
import type { ReportDocument, ReportMetric } from '@dt/contracts'
import CollectSourcePanel from '@/pages/Reports/Editor/components/CollectSourcePanel.vue'
import type { CollectSource } from '@/pages/Reports/Editor/scripts/collectSourceForm'

const EXISTING: CollectSource = {
  code: 'chiller_arc',
  name: '冷机归档',
  mode: 'archive',
  bucket: 'hour',
  agg: 'avg',
  offset: 0,
  window: null,
  points: [{ node_key: 's1:temp', key: 'temp', name: '供水温度', unit: '℃' }],
}

const EMPTY_DOC: ReportDocument = { type: 'doc', content: [] }

const PointPickerStub = {
  name: 'PointPickerDialog',
  props: ['modelValue'],
  emits: ['update:modelValue', 'pick'],
  template:
    "<button v-if=\"modelValue\" type=\"button\" data-test=\"pick-point\" @click=\"$emit('pick', { node_key: 's1:power', code: 'power', name: '功率', unit: 'kW', archive_enabled: false })\">选点</button>",
}

afterEach(() => vi.restoreAllMocks())

function mountPanel(
  sources: CollectSource[] = [EXISTING],
  metrics: ReportMetric[] = [],
) {
  return mount(CollectSourcePanel, {
    props: {
      modelValue: sources,
      document: EMPTY_DOC,
      metrics,
      disabled: false,
    },
    global: {
      stubs: {
        teleport: true,
        PointPickerDialog: PointPickerStub,
      },
    },
  })
}

async function clickBtn(wrapper: VueWrapper, text: string): Promise<void> {
  const btn = wrapper
    .findAllComponents(DtButton)
    .find((item) => item.text().includes(text))
  await btn?.trigger('click')
  await flushPromises()
}

function emitInput(wrapper: VueWrapper, labelPart: string, val: string): void {
  const input = wrapper.findAllComponents(DtInput).find((item) => {
    const label: unknown = item.props('label')
    return typeof label === 'string' && label.includes(labelPart)
  })
  input?.vm.$emit('update:modelValue', val)
}

function lastEmittedSources(wrapper: VueWrapper): CollectSource[] | undefined {
  return wrapper.emitted('update:modelValue')?.at(-1)?.[0] as
    CollectSource[] | undefined
}

describe('CollectSourcePanel', () => {
  it('新建采集来源、选点并提示未开启归档后保存', async () => {
    const wrapper = mountPanel([])
    await clickBtn(wrapper, '添加采集数据源')
    emitInput(wrapper, '来源名称', '一号冷站')
    emitInput(wrapper, '来源编码', 'station_1')

    const selects = wrapper.findAllComponents(DtSelect)
    selects[0]?.vm.$emit('update:modelValue', 'archive')
    selects[1]?.vm.$emit('update:modelValue', 'day')
    selects[2]?.vm.$emit('update:modelValue', 'sum')

    await clickBtn(wrapper, '选择采集点位')
    await wrapper.get('[data-test="pick-point"]').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('未开启归档')

    await clickBtn(wrapper, '应用采集数据源')
    const emitted = lastEmittedSources(wrapper)
    expect(emitted).toHaveLength(1)
    expect(emitted?.[0]?.code).toBe('station_1')
    expect(emitted?.[0]?.points[0]?.node_key).toBe('s1:power')
    wrapper.unmount()
  })

  it('支持复制来源、批量生成指标、拦截在用来源删除并允许删除未用来源', async () => {
    const usedMetric: ReportMetric = {
      name: '冷机温度',
      mode: 'window_agg',
      table: 'collect:chiller_arc',
      key: 'temp',
      agg: 'avg',
      offset: 0,
      anchor: 'period',
      unit: '℃',
    }
    const wrapper = mountPanel([EXISTING], [usedMetric])

    await wrapper.get('button[aria-label*="删除采集来源"]').trigger('click')
    expect(wrapper.text()).toContain('仍被指标或正文引用')
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()

    await clickBtn(wrapper, '生成指标')
    expect(wrapper.text()).toContain('均已生成指标')

    await wrapper.setProps({ metrics: [] })
    await clickBtn(wrapper, '生成指标')
    expect(wrapper.emitted('create-metrics')?.[0]?.[0]).toHaveLength(1)

    await clickBtn(wrapper, '复制')
    await clickBtn(wrapper, '应用采集数据源')
    expect(
      lastEmittedSources(wrapper)?.some((s) => s.code === 'chiller_arc_copy'),
    ).toBe(true)

    await wrapper.get('button[aria-label*="删除采集来源"]').trigger('click')
    expect(lastEmittedSources(wrapper)).toEqual([])
    wrapper.unmount()
  })

  it('编辑已有来源切换为实时快照，校验重复点位与非法偏移并支持移除点位', async () => {
    const existingCopy: CollectSource = {
      ...EXISTING,
      code: 'chiller_arc_copy',
      name: '冷机归档 副本',
    }
    const wrapper = mountPanel([EXISTING, existingCopy])

    await clickBtn(wrapper, '复制')
    await clickBtn(wrapper, '应用采集数据源')
    expect(
      lastEmittedSources(wrapper)?.some((s) => s.code === 'chiller_arc_copy2'),
    ).toBe(true)

    await clickBtn(wrapper, '配置')
    emitInput(wrapper, '报告期偏移', 'bad')
    await clickBtn(wrapper, '应用采集数据源')
    expect(wrapper.text()).toContain('报告期偏移须为 -120 到 120 的整数')
    emitInput(wrapper, '报告期偏移', '0')
    await flushPromises()

    await clickBtn(wrapper, '选择采集点位')
    await wrapper.get('[data-test="pick-point"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-test="pick-point"]').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('已在当前来源中')

    await wrapper.get('[aria-label="移除点位 功率"]').trigger('click')
    await flushPromises()
    expect(wrapper.text()).not.toContain('s1:power')

    wrapper
      .findAllComponents(DtSelect)
      .find((s) => s.props('label') === '取数模式')
      ?.vm.$emit('update:modelValue', 'live')
    await flushPromises()
    expect(wrapper.text()).toContain('实时快照直接读取采集端当前最新值')
    emitInput(wrapper, '单位（可选）', 'K')
    await clickBtn(wrapper, '应用采集数据源')

    expect(wrapper.text()).not.toContain('报告期偏移须为')
    expect(wrapper.emitted('update:modelValue')).toHaveLength(2)
    expect(lastEmittedSources(wrapper)?.[0]).toMatchObject({
      code: 'chiller_arc',
      mode: 'live',
      window: null,
      points: [expect.objectContaining({ unit: 'K' })],
    })
    wrapper.unmount()
  })
})
