/**
 * @fileoverview 焦点圈养组合式函数的挂载聚焦、Tab 折返与卸载归还焦点测试。
 */
import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { defineComponent, h, ref, type PropType } from 'vue'

import { useFocusTrap } from '../src/useFocusTrap'

/** 挂载焦点圈养测试用宿主组件。 */
const Host = defineComponent({
  props: {
    buttons: { type: Array as PropType<string[]>, default: () => [] },
  },
  /**
   * 启用焦点圈养并按参数渲染按钮列表。
   * @param props 组件属性
   */
  setup(props, { expose }) {
    const panel = ref<HTMLElement | null>(null)
    const { trapTab } = useFocusTrap(panel)
    expose({ panel, trapTab })
    return () =>
      h(
        'div',
        { ref: panel, tabindex: '-1', 'data-test': 'panel' },
        props.buttons.map((name) =>
          h('button', { type: 'button', 'data-test': name }, name),
        ),
      )
  },
})

/** 测试宿主组件暴露的实例接口。 */
type HostVm = { panel: HTMLElement | null; trapTab: (e: KeyboardEvent) => void }

/**
 * 挂载包含指定按钮的焦点圈养宿主组件。
 * @param buttons 待渲染的按钮标识列表
 */
function mountHost(buttons: string[] = []) {
  return mount(Host, { props: { buttons }, attachTo: document.body })
}

/**
 * 构造可取消的 Tab 键盘事件。
 * @param shiftKey 是否同时按下 Shift 键
 */
function tab(shiftKey = false): KeyboardEvent {
  return new KeyboardEvent('keydown', {
    key: 'Tab',
    shiftKey,
    cancelable: true,
  })
}

/**
 * 获取挂载宿主内指定测试标记的 DOM 元素。
 * @param wrapper 组件挂载包装器
 * @param name 目标元素的 data-test 标识
 */
function el(wrapper: ReturnType<typeof mountHost>, name: string): HTMLElement {
  return wrapper.get(`[data-test="${name}"]`).element as HTMLElement
}

/** 验证挂载聚焦与卸载归还焦点的生命周期行为。 */
describe('挂载与归还', () => {
  /** 验证组件挂载后焦点落在面板元素上。 */
  it('挂载后初始焦点落在面板上', async () => {
    const wrapper = mountHost(['one'])

    await vi.waitFor(() =>
      expect(document.activeElement).toBe(el(wrapper, 'panel')),
    )
    wrapper.unmount()
  })

  /** 验证组件卸载后焦点归还挂载前的触发元素。 */
  it('卸载把焦点归还挂载前聚焦的元素', async () => {
    const outside = document.createElement('button')
    document.body.append(outside)
    outside.focus()

    const wrapper = mountHost(['one'])
    await vi.waitFor(() =>
      expect(document.activeElement).toBe(el(wrapper, 'panel')),
    )

    wrapper.unmount()
    expect(document.activeElement).toBe(outside)
    outside.remove()
  })
})

/** 验证 Tab 与 Shift+Tab 在焦点边界处的折返与锁定行为。 */
describe('Tab 折返', () => {
  /** 验证末个可聚焦元素按 Tab 折返至首个元素。 */
  it('在最后一个可聚焦元素上 Tab，折回第一个', () => {
    const wrapper = mountHost(['first', 'last'])
    el(wrapper, 'last').focus()

    const event = tab()
    ;(wrapper.vm as unknown as HostVm).trapTab(event)

    expect(event.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(el(wrapper, 'first'))
    wrapper.unmount()
  })

  /** 验证中间或非边缘元素按 Tab 时交由浏览器默认顺序处理。 */
  it('不在边缘时不拦截，交给浏览器顺序走', () => {
    const wrapper = mountHost(['first', 'middle', 'last'])
    el(wrapper, 'first').focus()

    const event = tab()
    ;(wrapper.vm as unknown as HostVm).trapTab(event)

    expect(event.defaultPrevented).toBe(false)
    wrapper.unmount()
  })

  /** 验证首个可聚焦元素按 Shift+Tab 折返至末个元素。 */
  it('在第一个元素上 Shift+Tab，折到最后一个', () => {
    const wrapper = mountHost(['first', 'last'])
    el(wrapper, 'first').focus()

    const event = tab(true)
    ;(wrapper.vm as unknown as HostVm).trapTab(event)

    expect(event.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(el(wrapper, 'last'))
    wrapper.unmount()
  })

  /** 验证焦点在面板自身时按 Shift+Tab 跳转至末个元素。 */
  it('焦点还停在面板自身时 Shift+Tab 落到最后一个', () => {
    const wrapper = mountHost(['first', 'last'])
    el(wrapper, 'panel').focus()

    const event = tab(true)
    ;(wrapper.vm as unknown as HostVm).trapTab(event)

    expect(document.activeElement).toBe(el(wrapper, 'last'))
    wrapper.unmount()
  })

  /** 验证面板内无可聚焦元素时将焦点锁定在面板自身。 */
  it('面板里一个可聚焦元素都没有时，Tab 锁在面板上', () => {
    const wrapper = mountHost([])
    el(wrapper, 'panel').focus()

    const event = tab()
    ;(wrapper.vm as unknown as HostVm).trapTab(event)

    expect(event.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(el(wrapper, 'panel'))
    wrapper.unmount()
  })

  /** 验证不可见元素不作为 Tab 折返边界。 */
  it('藏起来的元素不算折返边缘', () => {
    const wrapper = mountHost(['first', 'visibleLast', 'hiddenLast'])
    Object.defineProperty(el(wrapper, 'hiddenLast'), 'offsetParent', {
      get: () => null,
    })
    el(wrapper, 'visibleLast').focus()

    const event = tab()
    ;(wrapper.vm as unknown as HostVm).trapTab(event)

    expect(event.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(el(wrapper, 'first'))
    wrapper.unmount()
  })
})
