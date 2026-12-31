/** @fileoverview 验证快捷键让位判定在不同焦点元素与弹窗上下文下的行为。 */
import { afterEach, describe, expect, it } from 'vitest'

import { isFormFocused } from '@/pages/DashboardEditor/scripts/isFormFocused'

/**
 * 创建带指定属性的测试元素。
 * @param tag 元素标签名
 * @param attrs 需要设置的属性映射
 */
function el(tag: string, attrs: Record<string, string> = {}): HTMLElement {
  const node = document.createElement(tag)
  for (const [name, value] of Object.entries(attrs)) {
    node.setAttribute(name, value)
  }
  return node
}

/**
 * 挂载宿主节点并聚焦目标元素。
 * @param target 需要获得焦点的元素
 * @param host 挂载到文档主体的根元素
 */
function mountAndFocus(target: HTMLElement, host: HTMLElement = target): void {
  document.body.replaceChildren(host)
  target.focus()
}

afterEach(() => {
  document.body.replaceChildren()
})

/** 验证不同焦点目标下快捷键是否让位。 */
describe('让位', () => {
  /** 验证原生输入框与文本域获焦时让位。 */
  it('input 与 textarea 让位', () => {
    mountAndFocus(el('input'))
    expect(isFormFocused()).toBe(true)
    mountAndFocus(el('textarea'))
    expect(isFormFocused()).toBe(true)
  })

  /** 验证可编辑区域获焦时让位而显式禁用的元素不让位。 */
  it('contenteditable 让位，显式 false 不让', () => {
    mountAndFocus(el('div', { contenteditable: '', tabindex: '0' }))
    expect(isFormFocused()).toBe(true)
    mountAndFocus(el('div', { contenteditable: 'false', tabindex: '0' }))
    expect(isFormFocused()).toBe(false)
  })

  /** 验证下拉组合框触发器按钮获焦时让位。 */
  it('combobox 触发器按钮让位——它的方向键不吞冒泡', () => {
    mountAndFocus(el('button', { role: 'combobox' }))
    expect(isFormFocused()).toBe(true)
  })

  /** 验证弹窗内部的普通按钮获焦时让位。 */
  it('弹窗里的普通按钮也让位', () => {
    const dialog = el('div', { role: 'dialog' })
    const button = el('button')
    dialog.append(button)
    mountAndFocus(button, dialog)
    expect(isFormFocused()).toBe(true)
  })

  /** 验证画布区域的普通按钮获焦时不让位。 */
  it('画布区的普通按钮不让位', () => {
    mountAndFocus(el('button'))
    expect(isFormFocused()).toBe(false)
  })

  /** 验证无活动焦点元素时不让位。 */
  it('没有焦点时不让位', () => {
    const paragraph = el('p')
    paragraph.textContent = '无'
    document.body.replaceChildren(paragraph)
    expect(isFormFocused()).toBe(false)
  })
})
