/** @fileoverview 报告编辑器快捷键作用域与多页签隔离测试。 */
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, h, KeepAlive, ref } from 'vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ReportDocument } from '@dt/contracts'
import * as dataset from '@/api/dataset'

// 示例报告文档。
const SAMPLE_DOC: ReportDocument = {
  type: 'doc',
  content: [
    {
      type: 'paragraph',
      content: [{ type: 'text', text: '原始段落' }],
    },
  ],
}

/** 配置编辑器运行所需的测试环境与资源加载模拟。 */
function stubUmoEnvironment(): void {
  if (document.doctype === null) {
    document.insertBefore(
      document.implementation.createDocumentType('html', '', ''),
      document.documentElement,
    )
  }
  vi.spyOn(dataset, 'listDatasetTables').mockResolvedValue({
    items: [],
    total: 0,
    page: 1,
    size: 200,
  })
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  vi.spyOn(console, 'log').mockImplementation(() => undefined)
  vi.spyOn(console, 'info').mockImplementation(() => undefined)
  const appendChild = document.head.appendChild.bind(document.head)
  vi.spyOn(document.head, 'appendChild').mockImplementation(
    <TNode extends Node>(node: TNode): TNode => {
      if (
        node instanceof HTMLScriptElement ||
        node instanceof HTMLLinkElement
      ) {
        queueMicrotask(() => node.dispatchEvent(new Event('load')))
        return node
      }
      return appendChild(node)
    },
  )
}

/**
 * 向目标元素派发可冒泡且可取消的键盘按下事件。
 * @param target 接收键盘事件的目标对象。
 * @param key 按键字符标识。
 * @param code 物理按键编码。
 * @param keyCode 数字键码。
 * @param ctrlKey 是否同时按下 Ctrl 键。
 */
function dispatchKey(
  target: EventTarget,
  key: string,
  code: string,
  keyCode: number,
  ctrlKey: boolean,
): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    key,
    code,
    keyCode,
    which: keyCode,
    ctrlKey,
    bubbles: true,
    cancelable: true,
  })
  target.dispatchEvent(event)
  return event
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
})

afterEach(async () => {
  try {
    document.body.replaceChildren()
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    await vi.runAllTimersAsync()
  } finally {
    vi.useRealTimers()
    vi.restoreAllMocks()
  }
})

/** 验证快捷键不劫持外部或容器内原生输入框，且切换页签后全局快捷键仍可用。 */
it('不劫持外部输入框与切换 KeepAlive 页签后的全局 Ctrl+Z/Ctrl+Y/Esc', async () => {
  stubUmoEnvironment()
  const ReportEditor = (
    await import('@/pages/Reports/Editor/components/ReportEditor.vue')
  ).default

  const OtherTab = defineComponent({
    name: 'OtherTab',
    /** 渲染用于页签切换验证的占位组件。 */
    setup() {
      return () => h('div', { class: 'other-tab' }, '大屏编辑器')
    },
  })

  const active = ref<'report' | 'other'>('report')
  const Host = defineComponent({
    /** 渲染外部输入框与可切换的页签宿主容器。 */
    setup() {
      return () =>
        h('div', [
          h('input', { class: 'external-input', type: 'text' }),
          h(KeepAlive, null, {
            default: () =>
              active.value === 'report'
                ? h(ReportEditor, { key: 'r1', modelValue: SAMPLE_DOC })
                : h(OtherTab, { key: 'other' }),
          }),
        ])
    },
  })

  const windowKeys: string[] = []
  /**
   * 记录窗口级键盘按下事件的组合键名称。
   * @param ev 键盘事件对象。
   */
  const onWindowKeydown = (ev: KeyboardEvent): void => {
    windowKeys.push(`${ev.ctrlKey ? 'ctrl+' : ''}${ev.key.toLowerCase()}`)
  }
  window.addEventListener('keydown', onWindowKeydown)

  const wrapper = mount(Host, { attachTo: document.body })
  try {
    await vi.waitFor(() => {
      expect(wrapper.find('.umo-editor-container').exists()).toBe(true)
      expect(wrapper.find('.ProseMirror').exists()).toBe(true)
    })

    const externalInput = wrapper.get('.external-input').element
    if (externalInput instanceof HTMLInputElement) externalInput.focus()
    const inputUndo = dispatchKey(externalInput, 'z', 'KeyZ', 90, true)
    expect(inputUndo.defaultPrevented).toBe(false)
    expect(windowKeys).toContain('ctrl+z')

    const innerInput = document.createElement('input')
    innerInput.type = 'text'
    wrapper.get('.umo-editor-container').element.appendChild(innerInput)
    innerInput.focus()
    const innerUndo = dispatchKey(innerInput, 'z', 'KeyZ', 90, true)
    expect(innerUndo.defaultPrevented).toBe(false)

    windowKeys.length = 0
    active.value = 'other'
    await flushPromises()
    const otherEl = wrapper.get('.other-tab').element
    const tabUndo = dispatchKey(otherEl, 'z', 'KeyZ', 90, true)
    const tabRedo = dispatchKey(otherEl, 'y', 'KeyY', 89, true)
    const tabEsc = dispatchKey(otherEl, 'Escape', 'Escape', 27, false)
    expect(tabUndo.defaultPrevented).toBe(false)
    expect(tabRedo.defaultPrevented).toBe(false)
    expect(tabEsc.defaultPrevented).toBe(false)
    expect(windowKeys).toEqual(['ctrl+z', 'ctrl+y', 'escape'])
  } finally {
    window.removeEventListener('keydown', onWindowKeydown)
    wrapper.unmount()
    await flushPromises()
  }
})

/** 验证关闭其中一个报告页签后，另一个实例的工具栏快捷键仍可正常响应。 */
it('关闭两个报告页签中的其一时不破坏另一实例的容器内快捷键', async () => {
  stubUmoEnvironment()
  const ReportEditor = (
    await import('@/pages/Reports/Editor/components/ReportEditor.vue')
  ).default

  const showFirst = ref(true)
  const Host = defineComponent({
    /** 渲染两个并列的报告编辑器实例容器。 */
    setup() {
      return () =>
        h('div', [
          showFirst.value
            ? h('div', { class: 'slot-1' }, [
                h(ReportEditor, { modelValue: SAMPLE_DOC }),
              ])
            : null,
          h('div', { class: 'slot-2' }, [
            h(ReportEditor, { modelValue: SAMPLE_DOC }),
          ]),
        ])
    },
  })

  const wrapper = mount(Host, { attachTo: document.body })
  try {
    await vi.waitFor(() => {
      expect(wrapper.findAll('.ProseMirror')).toHaveLength(2)
    })

    showFirst.value = false
    await flushPromises()
    expect(wrapper.findAll('.ProseMirror')).toHaveLength(1)

    const secondToolbar = wrapper.get('.slot-2 .umo-toolbar').element
    const undoInSecond = dispatchKey(secondToolbar, 'z', 'KeyZ', 90, true)
    expect(undoInSecond.defaultPrevented).toBe(true)
  } finally {
    wrapper.unmount()
    await flushPromises()
  }
})
