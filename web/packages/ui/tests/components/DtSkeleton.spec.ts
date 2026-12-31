/** @fileoverview 验证骨架屏组件在不同形状与行数输入下的渲染契约。 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import DtSkeleton from '../../src/components/DtSkeleton/DtSkeleton.vue'

/** 骨架屏组件的属性类型。 */
type SkeletonProps = InstanceType<typeof DtSkeleton>['$props']

/**
 * 计算骨架屏渲染的行节点数量。
 * @param props 骨架屏组件属性。
 */
function lineCount(props: Partial<SkeletonProps>): number {
  return mount(DtSkeleton, { props }).findAll('.dt-skeleton--line').length
}

/** 校验骨架屏默认形态与圆形、多行形态互斥关系。 */
describe('DtSkeleton 形状', () => {
  /** 验证默认渲染整块骨架占位。 */
  it('缺省是一整块', () => {
    const wrapper = mount(DtSkeleton)
    expect(wrapper.find('.dt-skeleton--block').exists()).toBe(true)
    expect(wrapper.find('.dt-skeleton-lines').exists()).toBe(false)
  })

  /** 验证圆形模式应用圆形样式类。 */
  it('circle 时圆角拉满，用于头像', () => {
    const wrapper = mount(DtSkeleton, { props: { circle: true } })
    expect(wrapper.find('.dt-skeleton').classes()).toContain(
      'dt-skeleton--circle',
    )
  })

  /** 验证多行模式下不渲染整块占位。 */
  it('多行模式下不再渲染整块', () => {
    const wrapper = mount(DtSkeleton, { props: { lines: 3 } })
    expect(wrapper.find('.dt-skeleton--block').exists()).toBe(false)
  })

  /** 验证多行模式忽略圆形样式选项。 */
  it('circle 对多行模式无效：那是两种形状', () => {
    const wrapper = mount(DtSkeleton, { props: { lines: 2, circle: true } })
    expect(wrapper.find('.dt-skeleton--circle').exists()).toBe(false)
  })
})

/** 校验骨架屏行数归一化与边界回退行为。 */
describe('DtSkeleton 行数', () => {
  /** 验证按正整数行数渲染对应行节点。 */
  it('按行数渲染', () => {
    expect(lineCount({ lines: 3 })).toBe(3)
  })

  /** 验证单行输入也进入多行渲染分支。 */
  it('单行也走多行分支', () => {
    expect(lineCount({ lines: 1 })).toBe(1)
  })

  /** 验证零或负数行数回退为整块形态。 */
  it.each([0, -2])('%j 行退回整块', (lines) => {
    expect(lineCount({ lines })).toBe(0)
  })

  /** 验证非有限数值行数回退为整块形态。 */
  it.each([Number.NaN, Number.POSITIVE_INFINITY])(
    '⚠ %j 行退回整块，不让 v-for 拿到非整数',
    (lines) => {
      expect(lineCount({ lines })).toBe(0)
    },
  )

  /** 验证小数行数向下取整后渲染。 */
  it('小数行数向下取整', () => {
    expect(lineCount({ lines: 2.7 })).toBe(2)
  })
})

/** 校验骨架屏多行与单行的宽度分布契约。 */
describe('DtSkeleton 行宽', () => {
  /**
   * 读取指定行数下各行的内联样式。
   * @param lines 渲染行数。
   */
  function widths(lines: number): (string | undefined)[] {
    return mount(DtSkeleton, { props: { lines } })
      .findAll('.dt-skeleton--line')
      .map((line) => line.attributes('style'))
  }

  /** 验证多行模式下首行铺满且末行缩短。 */
  it('末行短一截，像一段自然结束的文字', () => {
    const styles = widths(3)
    expect(styles[0]).toContain('100%')
    expect(styles[2]).toContain('60%')
  })

  /** 验证单行模式下行宽保持铺满。 */
  it('只有一行时铺满：一行就收窄会看着像出错', () => {
    expect(widths(1)[0]).toContain('100%')
  })
})
