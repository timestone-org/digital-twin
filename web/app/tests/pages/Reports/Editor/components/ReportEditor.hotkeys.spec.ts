/**
 * @fileoverview 真实 Umo 运行时的快捷键作用域与 KeepAlive 隔离契约：
 * 不得劫持外部输入框、其它 KeepAlive 页签的 Ctrl+Z/Ctrl+Y/Esc，且多报告页签关闭其一时不清空其余实例。
 */
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, h, KeepAlive, ref } from 'vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ReportDocument } from '@dt/contracts'
import * as dataset from '@/api/dataset'

const SAMPLE_DOC: ReportDocument = {
  type: 'doc',
  content: [
    {
      type: 'paragraph',
      content: [{ type: 'text', text: '原始段落' }],
    },
  ],
}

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

it('不劫持外部输入框与切换 KeepAlive 页签后的全局 Ctrl+Z/Ctrl+Y/Esc', async () => {
  stubUmoEnvironment()
  const ReportEditor = (
    await import('@/pages/Reports/Editor/components/ReportEditor.vue')
  ).default

  const OtherTab = defineComponent({
    name: 'OtherTab',
    setup() {
      return () => h('div', { class: 'other-tab' }, '大屏编辑器')
    },
  })

  const active = ref<'report' | 'other'>('report')
  const Host = defineComponent({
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

    // 1. 报告页外部输入框按 Ctrl+Z 不得被 Umo 阻止默认或截断冒泡
    const externalInput = wrapper.get('.external-input').element
    if (externalInput instanceof HTMLInputElement) externalInput.focus()
    const inputUndo = dispatchKey(externalInput, 'z', 'KeyZ', 90, true)
    expect(inputUndo.defaultPrevented).toBe(false)
    expect(windowKeys).toContain('ctrl+z')

    // 1b. 容器内部原生输入框按 Ctrl+Z 同样不得被 Umo 劫持
    const innerInput = document.createElement('input')
    innerInput.type = 'text'
    wrapper.get('.umo-editor-container').element.appendChild(innerInput)
    innerInput.focus()
    const innerUndo = dispatchKey(innerInput, 'z', 'KeyZ', 90, true)
    expect(innerUndo.defaultPrevented).toBe(false)

    // 2. 切走 KeepAlive 页签后，window 侧仍能正常收到 Ctrl+Z / Ctrl+Y / Escape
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

it('关闭两个报告页签中的其一时不破坏另一实例的容器内快捷键', async () => {
  stubUmoEnvironment()
  const ReportEditor = (
    await import('@/pages/Reports/Editor/components/ReportEditor.vue')
  ).default

  const showFirst = ref(true)
  const Host = defineComponent({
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

    // 关闭第一个报告实例
    showFirst.value = false
    await flushPromises()
    expect(wrapper.findAll('.ProseMirror')).toHaveLength(1)

    // 第二个实例的容器工具栏区（非 ProseMirror，仅由 Umo hotkeys 处理）仍响应 Ctrl+Z
    const secondToolbar = wrapper.get('.slot-2 .umo-toolbar').element
    const undoInSecond = dispatchKey(secondToolbar, 'z', 'KeyZ', 90, true)
    expect(undoInSecond.defaultPrevented).toBe(true)
  } finally {
    wrapper.unmount()
    await flushPromises()
  }
})
