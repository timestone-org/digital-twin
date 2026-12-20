/** @fileoverview 验证原生 title 提示宿主组件的接管、恢复与无障碍交互契约。 */
import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

import DtTipHost from '../../../src/components/DtTipHost/DtTipHost.vue'

/**
 * 挂载提示宿主组件。
 * @param delay 弹出延时毫秒数。
 */
function mountHost(delay = 0) {
  return mount(DtTipHost, { props: { delay }, attachTo: document.body })
}

/**
 * 创建并挂载带 title 属性的测试元素。
 * @param title 提示文本内容。
 * @param tag 创建的 HTML 标签名。
 */
function anchor(title = '拖入或点击添加', tag = 'button'): HTMLElement {
  const el = document.createElement(tag)
  el.setAttribute('title', title)
  document.body.append(el)
  return el
}

/** 查询当前页面中展示的提示气泡节点。 */
function bubble(): HTMLElement | null {
  return document.querySelector('[role="tooltip"]')
}

/**
 * 向目标节点派发悬停事件并等待视图更新。
 * @param el 悬停目标对象。
 */
async function hover(el: EventTarget): Promise<void> {
  el.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }))
  await nextTick()
  await nextTick()
}

afterEach(() => {
  document.body.innerHTML = ''
  vi.useRealTimers()
})

/** 校验提示宿主对原生 title 属性的接管、同步与恢复行为。 */
describe('DtTipHost 接管原生 title', () => {
  /** 验证悬停触发时移除目标元素的原生 title 属性。 */
  it('悬停时把 title 摘掉，系统气泡就没得弹了', async () => {
    const host = mountHost()
    const el = anchor()

    await hover(el)

    expect(el.hasAttribute('title')).toBe(false)
    host.unmount()
  })

  /** 验证延时弹出前已先行移除原生 title 属性。 */
  it('⚠ 摘 title 早于气泡弹出：延时里系统气泡不许有可乘之机', async () => {
    vi.useFakeTimers()
    const host = mountHost(350)
    const el = anchor()

    el.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }))

    expect(el.hasAttribute('title')).toBe(false)
    expect(bubble()).toBeNull()

    vi.advanceTimersByTime(350)
    await nextTick()
    await nextTick()

    expect(bubble()?.textContent).toBe('拖入或点击添加')
    host.unmount()
  })

  /** 验证提示气泡展示组件样式与原始提示文本。 */
  it('弹的是本项目的气泡，字就是那句 title', async () => {
    const host = mountHost()
    const el = anchor('数字孪生 · 拖入或点击添加')

    await hover(el)

    expect(bubble()?.className).toContain('dt-tip')
    expect(bubble()?.textContent).toBe('数字孪生 · 拖入或点击添加')
    host.unmount()
  })

  /** 验证移出目标后关闭气泡并恢复原始 title 属性。 */
  it('指针移到别处时收起，并把 title 原样装回去', async () => {
    const host = mountHost()
    const el = anchor()
    const other = document.createElement('div')
    document.body.append(other)

    await hover(el)
    await hover(other)

    expect(bubble()).toBeNull()
    expect(el.getAttribute('title')).toBe('拖入或点击添加')
    host.unmount()
  })

  /** 验证宿主卸载时恢复被接管元素的 title 属性。 */
  it('⚠ 宿主自己被卸载也要把 title 还回去，否则整页提示凭空少一批', async () => {
    const host = mountHost()
    const el = anchor()

    await hover(el)
    host.unmount()

    expect(el.getAttribute('title')).toBe('拖入或点击添加')
  })

  /** 验证展示期间更新 title 会重新接管并刷新气泡文案。 */
  it('⚠ 展开期间 Vue 把 title 重新写回来，要再摘一次', async () => {
    const host = mountHost()
    const el = anchor()

    await hover(el)
    el.setAttribute('title', '换了一句')
    await nextTick()
    await nextTick()

    expect(el.hasAttribute('title')).toBe(false)
    expect(bubble()?.textContent).toBe('换了一句')
    host.unmount()
  })

  /** 验证纯空白 title 不会触发提示气泡。 */
  it('空白 title 不弹，也不留个空气泡', async () => {
    const host = mountHost()
    const el = anchor('   ')

    await hover(el)

    expect(bubble()).toBeNull()
    host.unmount()
  })

  /** 验证无 title 属性的元素不会触发提示气泡。 */
  it('没有 title 的元素照样什么都不弹', async () => {
    const host = mountHost()
    const el = document.createElement('button')
    document.body.append(el)

    await hover(el)

    expect(bubble()).toBeNull()
    host.unmount()
  })

  /** 验证不接管 iframe 元素的 title 属性。 */
  it('⚠ iframe 的 title 是无障碍名不是提示，不许接管', async () => {
    const host = mountHost()
    const el = document.createElement('iframe')
    el.title = '嵌入的页面'
    el.srcdoc = '<p>嵌入内容</p>'
    document.body.append(el)

    await hover(el)

    expect(bubble()).toBeNull()
    expect(el.getAttribute('title')).toBe('嵌入的页面')
    host.unmount()
  })

  /** 验证悬停子元素时向上识别祖先元素的 title。 */
  it('title 挂在祖先上时，落在子孙上的指针也认', async () => {
    const host = mountHost()
    const outer = anchor('外层的说明', 'div')
    const inner = document.createElement('span')
    outer.append(inner)

    await hover(inner)

    expect(bubble()?.textContent).toBe('外层的说明')
    host.unmount()
  })

  /** 验证在同一目标内部移动指针不重新打开气泡。 */
  it('⚠ 指针在同一只上挪动不重开：重开会让气泡一路闪', async () => {
    const host = mountHost()
    const outer = anchor('外层的说明', 'div')
    const inner = document.createElement('span')
    outer.append(inner)

    await hover(outer)
    const first = bubble()
    await hover(inner)

    expect(bubble()).toBe(first)
    host.unmount()
  })
})

/** 校验提示宿主在键盘聚焦、关联属性、快捷键与定位上的契约。 */
describe('DtTipHost 无障碍', () => {
  /** 验证键盘聚焦目标元素时也能触发提示气泡。 */
  it('键盘聚焦同样弹：只认 hover 的提示键盘用户永远看不到', async () => {
    const host = mountHost()
    const el = anchor()

    el.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    await nextTick()
    await nextTick()

    expect(bubble()?.textContent).toBe('拖入或点击添加')
    host.unmount()
  })

  /** 验证气泡具备提示语义并与触发元素建立描述关联。 */
  it('气泡以 role=tooltip 承载语义，触发器经 aria-describedby 指过去', async () => {
    const host = mountHost()
    const el = anchor()

    await hover(el)

    expect(el.getAttribute('aria-describedby')).toBe(bubble()?.id)
    host.unmount()
  })

  /** 验证触发元素原有的描述关联属性保持不被修改。 */
  it('⚠ 元素本来就有的 aria-describedby 不许动，收起时也别删了人家的', async () => {
    const host = mountHost()
    const el = anchor()
    el.setAttribute('aria-describedby', 'somewhere-else')

    await hover(el)
    expect(el.getAttribute('aria-describedby')).toBe('somewhere-else')

    await hover(document.body)
    expect(el.getAttribute('aria-describedby')).toBe('somewhere-else')
    host.unmount()
  })

  /** 验证按 Esc 键可关闭气泡并恢复原始 title。 */
  it('Esc 可关掉，覆盖 WCAG 对悬浮内容的可消除要求', async () => {
    const host = mountHost()
    const el = anchor()

    await hover(el)
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await nextTick()

    expect(bubble()).toBeNull()
    expect(el.getAttribute('title')).toBe('拖入或点击添加')
    host.unmount()
  })

  /** 验证气泡采用固定定位以避开滚动容器裁切。 */
  it('气泡定位成 fixed，跨得过 overflow 容器', async () => {
    const host = mountHost()
    const el = anchor()

    await hover(el)

    expect(bubble()?.getAttribute('style')).toContain('position: fixed')
    host.unmount()
  })
})
