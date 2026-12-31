/** @fileoverview DtDigits 的字符切分、数字锁宽与无障碍文本契约测试。 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import DtDigits from '../../src/components/DtDigits/DtDigits.vue'

/**
 * 挂载组件并提取匹配选择器的格子原始文本列表。
 * @param value 待展示的原始字符串
 * @param selector 目标格子 CSS 选择器
 */
function cellsMatching(value: string, selector: string): string[] {
  return mount(DtDigits, { props: { value } })
    .findAll(selector)
    .map((cell) => cell.element.textContent ?? '')
}

/**
 * 提取所有展示格子的原始文本列表。
 * @param value 待展示的原始字符串
 */
function cells(value: string): string[] {
  return cellsMatching(value, '.dt-digits__cell')
}

/**
 * 提取标记为数字锁宽格子的原始文本列表。
 * @param value 待展示的原始字符串
 */
function digitCells(value: string): string[] {
  return cellsMatching(value, '.dt-digits__cell--digit')
}

/** 验证字符按字素簇切分为独立格子。 */
describe('DtDigits 切分', () => {
  /** 验证常规字符逐个切分为格子。 */
  it('逐字符切成格子', () => {
    expect(cells('12:30')).toEqual(['1', '2', ':', '3', '0'])
  })

  /** 验证空字符串不生成任何格子。 */
  it('空串不产生格子', () => {
    expect(cells('')).toEqual([])
  })

  /** 验证中文字符与空格按原样保留为格子。 */
  it('CJK 与空格照常保留', () => {
    expect(cells('08 周四')).toEqual(['0', '8', ' ', '周', '四'])
  })

  /** 验证组合字符序列保持为单个格子。 */
  it('⚠ 组合字符不被拆开：拆了会渲染成错乱字形', () => {
    expect(cells('é')).toEqual(['é'])
  })

  /** 验证零宽连接 emoji 序列保持为单个格子。 */
  it('ZWJ emoji 序列算一格', () => {
    expect(cells('👨‍👩‍👧')).toEqual(['👨‍👩‍👧'])
  })

  /** 验证辅助平面字符保持为单个格子。 */
  it('星标外的字符也只占一格', () => {
    expect(cells('𝟚')).toEqual(['𝟚'])
  })
})

/** 验证仅半角 ASCII 数字应用锁宽修饰类。 */
describe('DtDigits 锁宽', () => {
  /** 验证半角 ASCII 数字获得数字锁宽类。 */
  it('只有 ASCII 数字锁 1ch', () => {
    expect(digitCells('12:30')).toEqual(['1', '2', '3', '0'])
  })

  /** 验证冒号与连字符不应用数字锁宽类。 */
  it('冒号与连字符不锁宽，它们本来就是恒宽的', () => {
    expect(digitCells('--:--')).toEqual([])
  })

  /** 验证全角数字不应用数字锁宽类。 */
  it('⚠ 全角数字不锁宽：1ch 量的是当前字体半角 0 的宽度', () => {
    expect(digitCells('１２')).toEqual([])
  })

  /** 验证数学粗体数字不应用数字锁宽类。 */
  it('数学粗体数字同样不锁宽', () => {
    expect(digitCells('𝟚')).toEqual([])
  })
})

/** 验证无障碍整串文本与视觉格子的隐藏隔离。 */
describe('DtDigits 无障碍', () => {
  /** 验证读屏文本节点保留完整字符串。 */
  it('读屏读到的是完整的一串', () => {
    const wrapper = mount(DtDigits, { props: { value: '12:30' } })
    expect(wrapper.find('.dt-digits__text').text()).toBe('12:30')
  })

  /** 验证逐字视觉格子对辅助技术隐藏。 */
  it('逐字格子整体对读屏隐藏', () => {
    const wrapper = mount(DtDigits, { props: { value: '12:30' } })
    expect(wrapper.find('.dt-digits__cells').attributes('aria-hidden')).toBe(
      'true',
    )
  })

  /** 验证取值变化时读屏文本与视觉格子同步更新。 */
  it('外部改值时读屏文本与格子一起跟上', async () => {
    const wrapper = mount(DtDigits, { props: { value: '12:30' } })
    await wrapper.setProps({ value: '12:31' })
    expect(wrapper.find('.dt-digits__text').text()).toBe('12:31')
    expect(
      wrapper
        .findAll('.dt-digits__cell')
        .map((cell) => cell.element.textContent ?? ''),
    ).toEqual(['1', '2', ':', '3', '1'])
  })
})
