/**
 * @fileoverview @dt/ui 中危边界缺陷验证：列表续行、日历切月改时分、嵌套 title、
 * 颜色探针与解析、弹窗焦点陷阱、Safari IME、KeepAlive 下拉清理与大数舍入。
 */
import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, KeepAlive, nextTick, ref } from 'vue'

import DtColorInput from '../../src/components/DtColorInput/DtColorInput.vue'
import {
  resolveColorToHex,
  rgbToHex,
} from '../../src/components/DtColorInput/color'
import DateTimePanel from '../../src/components/DtDateTimeInput/DateTimePanel.vue'
import DtInput from '../../src/components/DtInput/DtInput.vue'
import { parseMarkdown } from '../../src/components/DtMarkdown/blocks'
import DtModal from '../../src/components/DtModal/DtModal.vue'
import {
  formatValue,
  normalize,
  stepFrom,
} from '../../src/components/DtNumberInput/number'
import DtSelect from '../../src/components/DtSelect/DtSelect.vue'
import { anchorOf } from '../../src/components/DtTipHost/nativeTitle'

afterEach(() => {
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('DtMarkdown 列表续行缩进', () => {
  it('1 空格或 Tab 续行不截断正文首字符', () => {
    const singleSpace = parseMarkdown('- item\n continued')
    const tabbed = parseMarkdown('- item\n\tcontinued')
    expect(singleSpace).toMatchObject([
      {
        kind: 'list',
        items: [[{ kind: 'paragraph', spans: [{ text: 'item\ncontinued' }] }]],
      },
    ])
    expect(tabbed).toMatchObject([
      {
        kind: 'list',
        items: [[{ kind: 'paragraph', spans: [{ text: 'item\ncontinued' }] }]],
      },
    ])
  })
})

describe('DateTimePanel 翻月后调整时分', () => {
  it('已选 1 月 31 日后翻到 2 月仅改小时，不跳月也不溢出到 3 月', async () => {
    const wrapper = mount(DateTimePanel, {
      props: { value: '2026-01-31T10:00', min: '', max: '' },
      attachTo: document.body,
    })
    await wrapper.get('button[aria-label="下个月"]').trigger('click')
    expect(wrapper.get('.dt-calendar__title').text()).toContain('2026 年 2 月')

    const triggers = wrapper.findAll('.dt-select__trigger')
    await triggers[0]?.trigger('click')
    await nextTick()
    const option14 = Array.from(
      document.querySelectorAll<HTMLElement>('.dt-select-menu [role="option"]'),
    ).find((node) => node.textContent?.trim() === '14')
    expect(option14).toBeDefined()
    option14?.click()
    await nextTick()

    expect(wrapper.emitted('change')).toEqual([['2026-01-31T14:00']])
    wrapper.unmount()
  })
})

describe('DtTipHost 嵌套 title 接管', () => {
  it('指针从已接管外层移入带 title 的内层后代时切换到内层', () => {
    const outer = document.createElement('div')
    const inner = document.createElement('button')
    inner.setAttribute('title', '内层提示')
    const icon = document.createElement('span')
    inner.append(icon)
    outer.append(inner)

    expect(anchorOf(inner, outer)).toBe(inner)
    expect(anchorOf(icon, outer)).toBe(inner)
  })
})

describe('DtColorInput 颜色解析与探针', () => {
  it('无效色值不回退宿主继承色，且 rgbToHex 锚定完整串并支持百分比通道', () => {
    const host = document.createElement('div')
    host.style.color = 'rgb(255, 255, 255)'
    document.body.append(host)

    expect(resolveColorToHex('not-a-color', host)).toBeNull()
    expect(rgbToHex('rgb(100%, 0%, 50%)')).toBe('#ff0080')
    expect(rgbToHex('rgb(255, 0, 50%)')).toBeNull()
    expect(rgbToHex('rgb(1, 2, 3) trailing')).toBeNull()
    expect(rgbToHex('prefix rgb(1, 2, 3)')).toBeNull()
  })

  it('挂载带宿主继承色的无效色值时取色器仍回落中性黑', async () => {
    const container = document.createElement('div')
    container.style.color = 'rgb(255, 255, 255)'
    document.body.append(container)

    const wrapper = mount(DtColorInput, {
      props: { modelValue: 'not-a-color' },
      attachTo: container,
    })
    await nextTick()
    expect(
      wrapper.get<HTMLInputElement>('input[type="color"]').element.value,
    ).toBe('#000000')
    wrapper.unmount()
  })
})

describe('DtModal 焦点陷阱边界', () => {
  it('跳过隐藏元素并拦住 panel 上的 Shift+Tab 以及零聚焦项时的 Tab', async () => {
    const wrapper = mount(DtModal, {
      props: { modelValue: true, title: '测试弹窗' },
      slots: {
        default:
          '<button class="first-btn">确定</button>' +
          '<button class="hidden-btn" style="display: none">隐藏</button>',
      },
      attachTo: document.body,
    })
    await nextTick()

    const modal = document.querySelector<HTMLElement>('.dt-modal')
    const panel = document.querySelector<HTMLElement>('.dt-modal__panel')
    const firstBtn = document.querySelector<HTMLElement>('.first-btn')
    expect(modal).not.toBeNull()
    expect(panel).not.toBeNull()
    expect(firstBtn).not.toBeNull()

    panel?.focus()
    const shiftTab = new KeyboardEvent('keydown', {
      key: 'Tab',
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    })
    panel?.dispatchEvent(shiftTab)
    expect(shiftTab.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(firstBtn)

    wrapper.unmount()

    const emptyModal = mount(DtModal, {
      props: { modelValue: true, title: '只读弹窗', showClose: false },
      slots: { header: '<span>无按钮头</span>', default: '<p>只读正文</p>' },
      attachTo: document.body,
    })
    await nextTick()
    const emptyPanel = document.querySelector<HTMLElement>('.dt-modal__panel')
    emptyPanel?.focus()
    const tab = new KeyboardEvent('keydown', {
      key: 'Tab',
      bubbles: true,
      cancelable: true,
    })
    emptyPanel?.dispatchEvent(tab)
    expect(tab.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(emptyPanel)
    emptyModal.unmount()
  })
})

describe('DtInput Safari IME 兼容', () => {
  it('keyCode 为 229 且 isComposing 为 false 时不误触发 enter', async () => {
    const wrapper = mount(DtInput, { props: { modelValue: '拼音' } })
    const input = wrapper.get('input')
    const event = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
    })
    Object.defineProperty(event, 'keyCode', { value: 229 })
    input.element.dispatchEvent(event)
    await nextTick()
    expect(wrapper.emitted('enter')).toBeUndefined()
    wrapper.unmount()
  })
})

describe('DtSelect KeepAlive 失活清理', () => {
  it('KeepAlive 切走时收起已展开下拉并移除 teleport 菜单', async () => {
    const showSelect = ref(true)
    const SelectPane = defineComponent({
      setup() {
        const value = ref('a')
        return () =>
          h(DtSelect, {
            modelValue: value.value,
            options: [
              { value: 'a', label: 'A' },
              { value: 'b', label: 'B' },
            ],
            'onUpdate:modelValue': (next: string | number | undefined) => {
              if (typeof next === 'string') value.value = next
            },
          })
      },
    })
    const OtherPane = defineComponent({
      setup() {
        return () => h('div', 'other')
      },
    })
    const Host = defineComponent({
      setup() {
        return () =>
          h(KeepAlive, null, {
            default: () => (showSelect.value ? h(SelectPane) : h(OtherPane)),
          })
      },
    })
    const wrapper = mount(Host, { attachTo: document.body })
    await wrapper.get('.dt-select__trigger').trigger('click')
    await nextTick()
    expect(document.querySelector('.dt-select-menu')).not.toBeNull()

    showSelect.value = false
    await nextTick()
    expect(document.querySelector('.dt-select-menu')).toBeNull()
    wrapper.unmount()
  })
})

describe('DtNumberInput 大数与越界精度防护', () => {
  it('超大有限数舍入或步进不溢出成 Infinity，越界 precision 不抛 RangeError', () => {
    expect(normalize(1e305, { precision: 4 })).toBe(1e305)
    expect(stepFrom(1e305, 1, { step: 0.0001 })).toBe(1e305)
    expect(formatValue(12.34, { precision: -2 })).toBe('12')
    expect(formatValue(12.5, { precision: 150 })).toBe(`12.5${'0'.repeat(99)}`)
    expect(formatValue(12.34, { precision: Number.NaN })).toBe('12.34')
  })
})
