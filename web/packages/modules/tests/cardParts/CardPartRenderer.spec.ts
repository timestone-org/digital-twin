/**
 * @fileoverview 验证卡片部件渲染器在未登记、加载失败与渲染异常时的占位降级与切换恢复行为。
 */
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'
import { defineComponent, h } from 'vue'

import CardPartRenderer from '../../src/cardParts/CardPartRenderer.vue'
import { defineCardPart } from '../../src/cardParts/define'
import {
  __resetCardParts,
  registerCardPart,
} from '../../src/cardParts/registry'
import type { CardCellView, CardPartMeta } from '../../src/cardParts/types'

// 示例卡片单元格视图数据
const CELL: CardCellView = {
  label: '出口温度',
  color: '',
  icon: '',
  values: { value: 42 },
  totals: { value: 42 },
  format: {
    unit: '℃',
    precision: 1,
    emptyText: '—',
    thousands: false,
    fixedDecimals: false,
  },
}

// 示例卡片部件元信息
const META: CardPartMeta = {
  slots: { value: { state: 'ok' } },
  hasSlots: true,
}

/** 原样输出传入配置的测试探针部件。 */
const Probe = defineComponent({
  props: {
    part: { type: Object, required: true },
    cell: { type: Object, required: true },
    meta: { type: Object, required: true },
  },
  setup: (props) => () =>
    h('i', { 'data-test': 'probe' }, JSON.stringify(props.part)),
})

/**
 * 注册指定类型与加载器的测试卡片部件。
 * @param kind 部件类型标识
 * @param component 异步组件加载函数
 */
function register(
  kind: string,
  component: () => Promise<{ default: unknown }>,
) {
  registerCardPart(
    defineCardPart({
      kind,
      label: kind,
      icon: 'gauge',
      hint: '演示。',
      slots: ['value'],
      fields: [{ key: 'color', label: '颜色', type: 'color', default: '' }],
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- 用例要塞各种坏加载器
      component: component as any,
    }),
  )
}

/**
 * 挂载指定类型与行配置的卡片部件渲染器。
 * @param kind 部件类型标识
 * @param row 部件行配置覆盖项
 */
function mountPart(kind: string, row: Record<string, unknown> = {}) {
  return mount(CardPartRenderer, {
    props: { kind, row: { kind, ...row }, cell: CELL, meta: META },
  })
}

afterEach(__resetCardParts)

/** 正常渲染路径下的属性传递契约。 */
describe('画得出来的时候', () => {
  /** 验证渲染器向部件透传三项核心属性并移除配置前缀。 */
  it('三件套喂给部件，且配置已去前缀', async () => {
    register('meter', () => Promise.resolve({ default: Probe }))
    const wrapper = mountPart('meter', { 'meter-color': '#f00', 'x-y': 1 })
    await flushPromises()

    expect(wrapper.find('[data-test="probe"]').text()).toBe('{"color":"#f00"}')
  })
})

/** 未登记、加载失败与渲染抛错时的降级占位契约。 */
describe('三条失败边界', () => {
  /** 验证部件类型未登记时渲染包含类型名的占位提示。 */
  it('档没登记时画占位并说是哪一档', async () => {
    const wrapper = mountPart('meter')
    await flushPromises()

    expect(wrapper.text()).toContain('meter')
    expect(wrapper.find('[data-test="probe"]').exists()).toBe(false)
  })

  /** 验证异步模块加载失败时渲染可区分的失败占位。 */
  it('chunk 加载失败时画占位，且与「没这档」分得开', async () => {
    register('meter', () => Promise.reject(new Error('boom')))
    const wrapper = mountPart('meter')
    await flushPromises()
    await flushPromises()
    await flushPromises()

    expect(wrapper.text()).toContain('没加载出来')
  })

  /** 验证部件自身渲染抛出异常时就地降级为错误占位。 */
  it('部件自己渲染抛错时就地拦下，画占位', async () => {
    const Boom = defineComponent({
      setup: () => () => {
        throw new Error('炸了')
      },
    })
    register('meter', () => Promise.resolve({ default: Boom }))
    const wrapper = mountPart('meter')
    await flushPromises()
    await flushPromises()

    expect(wrapper.text()).toContain('渲染失败')
  })

  /** 验证渲染异常后更新为有效数据时能够自动恢复渲染。 */
  it('渲染抛错后换了读数，部件重新画出来', async () => {
    const Picky = defineComponent({
      props: {
        part: { type: Object, required: true },
        cell: { type: Object, required: true },
        meta: { type: Object, required: true },
      },
      setup: (props) => () => {
        const values = props.cell.values as Record<string, unknown>
        if (values.value === 'bad') throw new Error('坏形状')
        return h('i', { 'data-test': 'probe' }, String(values.value))
      },
    })
    register('meter', () => Promise.resolve({ default: Picky }))
    const wrapper = mount(CardPartRenderer, {
      props: {
        kind: 'meter',
        row: { kind: 'meter' },
        cell: { ...CELL, values: { value: 'bad' } },
        meta: META,
      },
    })
    await flushPromises()
    await flushPromises()

    expect(wrapper.text()).toContain('渲染失败')

    await wrapper.setProps({ cell: { ...CELL, values: { value: 7 } } })
    await flushPromises()

    expect(wrapper.find('[data-test="probe"]').text()).toBe('7')
  })

  /** 验证加载器返回带 default 字段的对象时能够正常解析并渲染部件。 */
  it('加载器回的是 { default } 时也剥得开', async () => {
    register('meter', () => Promise.resolve({ default: Probe }))
    const wrapper = mountPart('meter')
    await flushPromises()

    expect(wrapper.find('[data-test="probe"]').exists()).toBe(true)
  })
})

/** 切换部件类型与卸载场景下的状态隔离契约。 */
describe('换档', () => {
  /** 验证切换至有效部件类型后清除前一类型的失败占位状态。 */
  it('上一档的失败痕迹不留给下一档', async () => {
    register('good', () => Promise.resolve({ default: Probe }))
    const wrapper = mountPart('bad')
    await flushPromises()
    expect(wrapper.text()).toContain('bad')

    await wrapper.setProps({ kind: 'good', row: { kind: 'good' } })
    await flushPromises()

    expect(wrapper.find('[data-test="probe"]').exists()).toBe(true)
  })

  /** 验证快速切换后旧部件的迟到加载失败不会覆盖当前有效部件。 */
  it('快速切档后，旧部件异步加载的迟到失败不会覆盖新部件', async () => {
    const rejections: Array<(reason?: unknown) => void> = []
    let attempts = 0
    register('slow-broken', () => {
      attempts += 1
      return new Promise((_resolve, reject) => {
        rejections.push(reject)
      })
    })
    register('good', () => Promise.resolve({ default: Probe }))
    const wrapper = mountPart('slow-broken')

    rejections.shift()?.(new Error('首次失败'))
    await flushPromises()
    expect(attempts).toBe(2)

    await wrapper.setProps({ kind: 'good', row: { kind: 'good' } })
    await flushPromises()
    expect(wrapper.find('[data-test="probe"]').exists()).toBe(true)

    rejections.shift()?.(new Error('重试仍失败'))
    await flushPromises()

    expect(wrapper.find('[data-test="probe"]').exists()).toBe(true)
    expect(wrapper.find('.cp-fallback').exists()).toBe(false)
    wrapper.unmount()
  })

  /** 验证组件卸载后在途加载失败不会再触发重试请求。 */
  it('卸载后，在途部件加载失败不会继续触发重试', async () => {
    let rejectPending: ((reason?: unknown) => void) | undefined
    let attempts = 0
    register('slow-unmount', () => {
      attempts += 1
      return new Promise((_resolve, reject) => {
        rejectPending = reject
      })
    })
    const wrapper = mountPart('slow-unmount')

    wrapper.unmount()
    rejectPending?.(new Error('卸载后失败'))
    await flushPromises()

    expect(attempts).toBe(1)
  })
})
