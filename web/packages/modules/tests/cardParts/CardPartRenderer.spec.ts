/**
 * @fileoverview 契约：部件装配点的三条失败边界。
 *
 * **守的是「加了部件但没反应」这一类静默故障**：档没登记、chunk 没加载出来、
 * 部件自己渲染抛错——三条都必须画出占位并说清是哪一种，且**只影响这一个部件**，
 * 不牵连同格的其它部件。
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

const META: CardPartMeta = {
  slots: { value: { state: 'ok' } },
  hasSlots: true,
}

/** 一个把收到的 props 原样吐出来的部件，用来验三件套确实喂对了。 */
const Probe = defineComponent({
  props: {
    part: { type: Object, required: true },
    cell: { type: Object, required: true },
    meta: { type: Object, required: true },
  },
  setup: (props) => () =>
    h('i', { 'data-test': 'probe' }, JSON.stringify(props.part)),
})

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

function mountPart(kind: string, row: Record<string, unknown> = {}) {
  return mount(CardPartRenderer, {
    props: { kind, row: { kind, ...row }, cell: CELL, meta: META },
  })
}

afterEach(__resetCardParts)

describe('画得出来的时候', () => {
  it('三件套喂给部件，且配置已去前缀', async () => {
    register('meter', () => Promise.resolve({ default: Probe }))
    const wrapper = mountPart('meter', { 'meter-color': '#f00', 'x-y': 1 })
    await flushPromises()

    expect(wrapper.find('[data-test="probe"]').text()).toBe('{"color":"#f00"}')
  })
})

describe('三条失败边界', () => {
  // ⚠ 静默留白就是「我加了部件但没反应」
  it('档没登记时画占位并说是哪一档', async () => {
    const wrapper = mountPart('meter')
    await flushPromises()

    expect(wrapper.text()).toContain('meter')
    expect(wrapper.find('[data-test="probe"]').exists()).toBe(false)
  })

  it('chunk 加载失败时画占位，且与「没这档」分得开', async () => {
    register('meter', () => Promise.reject(new Error('boom')))
    const wrapper = mountPart('meter')
    await flushPromises()
    await flushPromises()
    await flushPromises()

    expect(wrapper.text()).toContain('没加载出来')
  })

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

  // ⚠ 一帧坏数据不该让这一件永远停在占位上：数据好了要自己恢复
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

  /**
   * ⚠ 契约允许 `Promise.resolve({ default: C })`（第三方部件不走 `import()` 时就是它）。
   * 装配点不自己剥 `default` 的话，Vue 会把整个 `{ default: C }` 当组件，
   * 表现是这一格**既不渲染也不占位**——一块什么都不说的空白。
   */
  it('加载器回的是 { default } 时也剥得开', async () => {
    register('meter', () => Promise.resolve({ default: Probe }))
    const wrapper = mountPart('meter')
    await flushPromises()

    expect(wrapper.find('[data-test="probe"]').exists()).toBe(true)
  })
})

describe('换档', () => {
  it('上一档的失败痕迹不留给下一档', async () => {
    register('good', () => Promise.resolve({ default: Probe }))
    const wrapper = mountPart('bad')
    await flushPromises()
    expect(wrapper.text()).toContain('bad')

    await wrapper.setProps({ kind: 'good', row: { kind: 'good' } })
    await flushPromises()

    expect(wrapper.find('[data-test="probe"]').exists()).toBe(true)
  })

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
