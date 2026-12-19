/**
 * @fileoverview 回归测试：多报告编辑器共享 `<html theme-mode>` 引用计数与 KeepAlive 暂停（BUG-294）、
 * 外部正文 A→B→A 回退不丢同步（BUG-307）及 Umo 页面设置/长水印/越界尺寸与 PageDialog 恢复（BUG-308）。
 */
import type { ReportDocument, ReportPage } from '@dt/contracts'
import { DtButton, DtSelect } from '@dt/ui'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { KeepAlive, defineComponent, h, provide, ref, type PropType } from 'vue'

import { WORKSPACE_PAGE_KEY } from '@/features/workspace/context'
import PageDialog from '@/pages/Reports/Editor/components/PageDialog.vue'
import {
  acquireUmoTheme,
  releaseUmoTheme,
} from '@/pages/Reports/Editor/scripts/umoTheme'

vi.mock('@umoteam/editor/style', () => ({ default: '' }))

type UmoStubEvent =
  | 'created'
  | 'changed:pageSize'
  | 'changed:pageOrientation'
  | 'changed:pageMargin'
  | 'changed:pageWatermark'

const stubControl = vi.hoisted(() => ({
  emits: new Map<string, (event: UmoStubEvent, payload?: unknown) => void>(),
  setContent: vi.fn(),
  setPage: vi.fn(),
  setWatermark: vi.fn(),
}))

vi.mock('@umoteam/editor', async () => {
  const { defineComponent, h, onMounted, ref } = await import('vue')
  const UmoEditor = defineComponent({
    name: 'UmoEditorStub',
    props: {
      document: {
        type: Object as PropType<Record<string, unknown>>,
        default: () => ({}),
      },
      dicts: { type: Object, default: () => ({}) },
      page: { type: Object, default: () => ({}) },
    },
    emits: [
      'created',
      'changed:pageSize',
      'changed:pageOrientation',
      'changed:pageMargin',
      'changed:pageWatermark',
    ],
    setup(props, { emit, expose }) {
      const readInitial = () => props.document['content']
      const readTitle = () => props.document['title']
      const initial = readInitial()
      const isObj = (v: unknown): v is Record<string, unknown> =>
        v !== null && typeof v === 'object' && !Array.isArray(v)
      const doc = ref<Record<string, unknown>>(
        isObj(initial) ? initial : { type: 'doc' },
      )
      const rawTitle = readTitle()
      const id = typeof rawTitle === 'string' ? rawTitle : 'default'
      let onUpdate:
        | ((ev: {
            transaction: { docChanged: boolean }
            appendedTransactions: []
          }) => void)
        | undefined
      let pending: Record<string, unknown> | null = null
      const chain = {
        focus: () => chain,
        insertContent: (node: Record<string, unknown>) => {
          pending = node
          return chain
        },
        run: () => {
          if (pending) {
            const list = Array.isArray(doc.value['content'])
              ? doc.value['content']
              : []
            doc.value = { ...doc.value, content: [...list, pending] }
            pending = null
            onUpdate?.({
              transaction: { docChanged: true },
              appendedTransactions: [],
            })
          }
          return true
        },
      }
      expose({
        getJSON: () => doc.value,
        setContent: (next: Record<string, unknown>) => {
          doc.value = next
          stubControl.setContent(next)
        },
        setReadOnly: () => undefined,
        setPage: stubControl.setPage,
        setWatermark: stubControl.setWatermark,
      })
      stubControl.emits.set(id, (ev, payload) => emit(ev, payload))
      onMounted(() =>
        emit('created', {
          editor: {
            chain: () => chain,
            on: (_event: 'update', fn: typeof onUpdate) => {
              onUpdate = fn
            },
            off: () => {
              onUpdate = undefined
            },
          },
        }),
      )
      return () => h('div', { class: 'umo-stub' }, JSON.stringify(doc.value))
    },
  })
  return { UmoEditor, default: UmoEditor }
})

const ReportEditor = (
  await import('@/pages/Reports/Editor/components/ReportEditor.vue')
).default

const DOC_A: ReportDocument = {
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text: '版本A' }] }],
}
const DOC_B: ReportDocument = {
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text: '版本B' }] }],
}

afterEach(() => {
  stubControl.emits.clear()
  stubControl.setContent.mockReset()
  stubControl.setPage.mockReset()
  stubControl.setWatermark.mockReset()
  document.documentElement.removeAttribute('theme-mode')
  document.documentElement.style.colorScheme = ''
  vi.restoreAllMocks()
})

describe('BUG-294: 多报告编辑器共享 <html theme-mode> 且 KeepAlive 失活释放监听', () => {
  it('两个实例关闭其一时保留另一活跃实例的 theme-mode，全部离开后恢复原属性', () => {
    document.documentElement.setAttribute('theme-mode', 'custom-pre')
    const t1 = Symbol('tab1')
    const t2 = Symbol('tab2')

    acquireUmoTheme(t1)
    acquireUmoTheme(t1)
    acquireUmoTheme(t2)
    expect(document.documentElement.getAttribute('theme-mode')).toBe('light')

    releaseUmoTheme(t1)
    expect(document.documentElement.getAttribute('theme-mode')).toBe('light')

    releaseUmoTheme(t1)
    releaseUmoTheme(t2)
    expect(document.documentElement.getAttribute('theme-mode')).toBe(
      'custom-pre',
    )
  })

  it('KeepAlive 失活与 workspacePage.active=false 释放 theme-mode，重新激活恢复同步', async () => {
    const show = ref(true)
    const active = ref(true)
    const Host = defineComponent({
      setup() {
        provide(WORKSPACE_PAGE_KEY, { key: 'report', active, cached: true })
        return () =>
          h(KeepAlive, null, () =>
            show.value
              ? h(ReportEditor, { modelValue: DOC_A, title: 'tab-keep' })
              : null,
          )
      },
    })
    const wrapper = mount(Host)
    await flushPromises()
    expect(document.documentElement.getAttribute('theme-mode')).toBe('light')

    // KeepAlive 失活时释放主题占用
    show.value = false
    await flushPromises()
    expect(document.documentElement.getAttribute('theme-mode')).toBeNull()

    // 重新激活恢复主题，随后通过页签 active=false 再次暂停
    show.value = true
    await flushPromises()
    expect(document.documentElement.getAttribute('theme-mode')).toBe('light')

    active.value = false
    await flushPromises()
    expect(document.documentElement.getAttribute('theme-mode')).toBeNull()
    wrapper.unmount()
  })
})

describe('BUG-307: 消费 emitted 回显守卫，外部 A -> B -> A 回退不再被静默吞掉', () => {
  it('编辑器发出 A 后外部改为 B 再改回 A 时，仍向 Umo 同步回 A', async () => {
    const wrapper = mount(ReportEditor, {
      props: { modelValue: DOC_A, title: 'echo-tab' },
    })
    await flushPromises()

    // 编辑器内插入节点，产生新文档 A'
    wrapper.vm.insert({
      type: 'metricRef',
      attrs: { expr: '{用电}', precision: 2 },
    })
    await flushPromises()
    const editedDoc =
      wrapper.emitted<[ReportDocument]>('update:modelValue')?.[0]?.[0]
    expect(editedDoc).toBeDefined()
    if (!editedDoc) return

    // 父组件回传 A'（回显命中，不调 setContent 且清空 emitted）
    stubControl.setContent.mockClear()
    await wrapper.setProps({ modelValue: editedDoc })
    await flushPromises()
    expect(stubControl.setContent).not.toHaveBeenCalled()

    // 外部改为 B
    await wrapper.setProps({ modelValue: DOC_B })
    await flushPromises()
    expect(stubControl.setContent).toHaveBeenCalledTimes(1)

    // 外部再回退为 A'：不能因为陈旧 emitted 吞掉同步
    await wrapper.setProps({ modelValue: editedDoc })
    await flushPromises()
    expect(stubControl.setContent).toHaveBeenCalledTimes(2)
    expect(wrapper.text()).toContain('{用电}')
    wrapper.unmount()
  })
})

describe('BUG-308: Umo 页面设置同步保护长水印与非 A4 纸张，拒绝越界尺寸/边距并可经 PageDialog 修复', () => {
  it('初始化按非 A4 预设标记 default，忽略无变化/越界尺寸与边距，保留超 30 字水印并钳位字号', async () => {
    const longWatermark =
      '超过三十个字的正式机密报告水印文本用于验证不会被纸面空事件误清空'
    const wrapper = mount(ReportEditor, {
      props: {
        modelValue: DOC_A,
        title: 'page-tab',
        page: {
          size: 'A3',
          orientation: 'portrait',
          watermark: { text: longWatermark, font_size_pt: 36, rotation: -45 },
        },
      },
    })
    await flushPromises()

    // dicts.pageSizes 默认纸张应与 A3 对齐而非固定 A4
    const dicts = wrapper
      .findComponent({ name: 'UmoEditorStub' })
      .props('dicts') as {
      pageSizes?: Array<{ label: string; default?: boolean }>
    }
    expect(dicts.pageSizes?.find((item) => item.default)?.label).toBe('A3')

    const fire = stubControl.emits.get('page-tab')
    expect(fire).toBeDefined()
    if (!fire) return

    // 无变化的 A3 pageSize、越界 custom 尺寸与越界边距一律忽略
    fire('changed:pageSize', { pageSize: { width: 29.7, height: 42 } })
    fire('changed:pageSize', { pageSize: { width: 2, height: 99 } })
    fire('changed:pageMargin', {
      pageMargin: { top: -1, bottom: 2, left: 2, right: 2 },
    })
    fire('changed:pageMargin', {
      pageMargin: { top: 2, bottom: 2, left: 11, right: 2 },
    })
    // 超 30 字长水印期间收到空文本事件不得清空 watermark
    fire('changed:pageWatermark', { pageWatermark: { text: '' } })
    await flushPromises()
    expect(wrapper.emitted('update:page')).toBeUndefined()

    // 合法自定义尺寸、超过纸张可用宽度的边距被拒、以及超上限水印字号钳位到 100pt
    fire('changed:pageSize', { pageSize: { width: 15, height: 25 } })
    fire('changed:pageSize', { pageSize: { width: 15, height: 25 } })
    fire('changed:pageMargin', {
      pageMargin: { top: 2, bottom: 2, left: 7, right: 7 },
    })
    fire('changed:pageWatermark', {
      pageWatermark: { text: '内部审阅', fontSize: 160 },
    })
    await flushPromises()
    const updates = wrapper.emitted<[ReportPage]>('update:page') ?? []
    expect(updates).toHaveLength(2)
    expect(updates[0]?.[0]).toMatchObject({
      size: 'custom',
      width_cm: 15,
      height_cm: 25,
    })
    expect(updates[1]?.[0]?.watermark).toMatchObject({
      text: '内部审阅',
      font_size_pt: 100,
      rotation: -45,
    })
    wrapper.unmount()
  })

  it('PageDialog 切回标准纸张时清除陈旧非法 width_cm/height_cm 以恢复可保存状态', async () => {
    const wrapper = mount(PageDialog, {
      props: {
        modelValue: false,
        page: {
          size: 'custom',
          width_cm: 2,
          height_cm: 99,
          orientation: 'portrait',
        },
      },
      global: { stubs: { teleport: true } },
    })
    await wrapper.setProps({ modelValue: true })
    await flushPromises()

    const sizeSelect = wrapper
      .findAllComponents(DtSelect)
      .find((item) => item.props('label') === '纸张')
    sizeSelect?.vm.$emit('update:modelValue', 'A4')
    await flushPromises()

    await wrapper
      .findAllComponents(DtButton)
      .find((btn) => btn.text() === '应用')
      ?.trigger('click')
    const saved = wrapper.emitted<[ReportPage]>('save')?.[0]?.[0]
    expect(saved?.size).toBe('A4')
    expect(saved).not.toHaveProperty('width_cm')
    expect(saved).not.toHaveProperty('height_cm')
    wrapper.unmount()
  })
})
