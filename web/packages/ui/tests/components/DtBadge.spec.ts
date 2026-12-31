/** @fileoverview DtBadge 的显隐、计数截断、无障碍名称与语义色契约测试。 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import DtBadge from '../../src/components/DtBadge/DtBadge.vue'

/** DtBadge 组件属性类型。 */
type BadgeProps = InstanceType<typeof DtBadge>['$props']

/**
 * 挂载 DtBadge 组件供断言使用。
 * @param props 可选的组件属性覆写
 */
function mountBadge(props: Partial<BadgeProps> = {}) {
  return mount(DtBadge, { props, slots: { default: '<i class="host" />' } })
}

/**
 * 查找徽标标记节点。
 * @param wrapper 已挂载的组件包装器
 */
function mark(wrapper: ReturnType<typeof mountBadge>) {
  return wrapper.find('.dt-badge__mark')
}

/** 验证徽标在不同取值与模式下的显隐行为。 */
describe('DtBadge 显隐', () => {
  /** 验证提供计数时显示对应数值。 */
  it('有计数时显示', () => {
    expect(mark(mountBadge({ value: 3 })).text()).toBe('3')
  })

  /** 验证未提供取值时不显示徽标。 */
  it('没给取值时不显示', () => {
    expect(mark(mountBadge()).exists()).toBe(false)
  })

  /** 验证空字符串取值时不显示徽标。 */
  it('空串不显示', () => {
    expect(mark(mountBadge({ value: '' })).exists()).toBe(false)
  })

  /** 验证默认配置下零值不显示徽标。 */
  it('计数为 0 时缺省不显示', () => {
    expect(mark(mountBadge({ value: 0 })).exists()).toBe(false)
  })

  /** 验证启用 showZero 时零值会显示。 */
  it('showZero 时 0 也显示', () => {
    expect(mark(mountBadge({ value: 0, showZero: true })).text()).toBe('0')
  })

  /** 验证 NaN 与负无穷值不会渲染徽标。 */
  it.each([Number.NaN, Number.NEGATIVE_INFINITY])(
    '⚠ %j 不显示，不把它画进徽标',
    (value) => {
      expect(mark(mountBadge({ value })).exists()).toBe(false)
    },
  )

  /** 验证圆点模式忽略取值并始终显示。 */
  it('dot 模式恒显，与取值无关', () => {
    expect(mark(mountBadge({ dot: true })).exists()).toBe(true)
  })

  /** 验证圆点模式不输出数字文本。 */
  it('dot 模式不渲染数字', () => {
    expect(mark(mountBadge({ dot: true, value: 9 })).text()).toBe('')
  })

  /** 验证默认插槽内容正常渲染。 */
  it('被标注的元素照常渲染', () => {
    expect(mountBadge({ value: 1 }).find('.host').exists()).toBe(true)
  })
})

/** 验证徽标的计数格式化、上限裁剪与文本取值行为。 */
describe('DtBadge 计数', () => {
  /** 验证未超过上限时原样展示数字。 */
  it('未超限时原样显示', () => {
    expect(mark(mountBadge({ value: 99 })).text()).toBe('99')
  })

  /** 验证超过默认上限时显示加号后缀。 */
  it('超限显示 n+', () => {
    expect(mark(mountBadge({ value: 100 })).text()).toBe('99+')
  })

  /** 验证自定义上限生效。 */
  it('自定义上限', () => {
    expect(mark(mountBadge({ value: 20, max: 9 })).text()).toBe('9+')
  })

  /** 验证正无穷值按超限格式展示。 */
  it('⚠ Infinity 落进超限分支而不是被当成空', () => {
    expect(mark(mountBadge({ value: Number.POSITIVE_INFINITY })).text()).toBe(
      '99+',
    )
  })

  /** 验证非法上限值回退到默认上限 99。 */
  it.each([Number.NaN, -1])('非法上限 %j 回退 99', (max) => {
    expect(mark(mountBadge({ value: 500, max })).text()).toBe('99+')
  })

  /** 验证上限为 0 时正数按超限显示。 */
  it('max=0 合法：任何正数都算超限', () => {
    expect(mark(mountBadge({ value: 1, max: 0 })).text()).toBe('0+')
  })

  /** 验证文本取值不受计数规则处理。 */
  it('文本取值原样显示，不走计数那套', () => {
    expect(mark(mountBadge({ value: 'NEW' })).text()).toBe('NEW')
  })
})

/** 验证徽标的无障碍属性与语义色映射。 */
describe('DtBadge 无障碍与语义色', () => {
  /** 验证计数模式的默认可读名称与文本一致。 */
  it('计数模式的可读名称就是显示文本', () => {
    expect(mark(mountBadge({ value: 5 })).attributes('aria-label')).toBe('5')
  })

  /** 验证圆点模式提供默认可读名称。 */
  it('⚠ dot 模式没有可读内容，给一句缺省名称', () => {
    expect(mark(mountBadge({ dot: true })).attributes('aria-label')).toBe(
      '有新内容',
    )
  })

  /** 验证显式 ariaLabel 可覆写默认可读名称。 */
  it('ariaLabel 覆写缺省名称', () => {
    const wrapper = mountBadge({ value: 5, ariaLabel: '5 条未读' })
    expect(mark(wrapper).attributes('aria-label')).toBe('5 条未读')
  })

  /** 验证徽标使用 status 角色进行无障碍播报。 */
  it('用 role=status 播报，不打断当前朗读', () => {
    expect(mark(mountBadge({ value: 1 })).attributes('role')).toBe('status')
  })

  /** 验证默认语义色为危险色变量。 */
  it('缺省是 danger 色', () => {
    expect(mark(mountBadge({ value: 1 })).attributes('style')).toContain(
      '--state-danger',
    )
  })

  /** 验证各 intent 映射到对应的语义色变量。 */
  it.each([
    ['primary', '--accent-primary'],
    ['success', '--state-success'],
    ['warning', '--state-warning'],
    ['info', '--state-info'],
    ['neutral', '--text-secondary'],
  ] as const)('intent=%s 取 %s', (intent, token) => {
    const wrapper = mountBadge({ value: 1, intent })
    expect(mark(wrapper).attributes('style')).toContain(token)
  })
})
