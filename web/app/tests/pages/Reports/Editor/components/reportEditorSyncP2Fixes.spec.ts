/**
 * @fileoverview 验证多报告编辑器共享主题占用与页签失活释放、外部文档回退同步、
 * 页面设置校验保护与 PageDialog 恢复标准纸张行为。
 */
import type { ReportDocument, ReportPage } from '@dt/contracts'
import { DtButton, DtSelect } from '@dt/ui'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  KeepAlive,
  defineComponent,
  h,
  provide,
  reactive,
  ref,
  type PropType,
} from 'vue'
import { sameCanonicalDocument } from '@/pages/Reports/scripts/reportDocument'

import { WORKSPACE_PAGE_KEY } from '@/features/workspace/context'
import PageDialog from '@/pages/Reports/Editor/components/PageDialog.vue'
import {
  acquireUmoTheme,
  releaseUmoTheme,
} from '@/pages/Reports/Editor/scripts/umoTheme'

vi.mock('@umoteam/editor/style', () => ({ default: '' }))

/** 编辑器替身组件支持的事件名称集合。 */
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
    /**
     * 初始化编辑器替身组件的状态与暴露接口。
     * @param props 组件属性。
     */
    setup(props, { emit, expose }) {
      /** 读取初始文档正文配置。 */
      const readInitial = () => props.document['content']
      /** 读取文档标题标识。 */
      const readTitle = () => props.document['title']
      const initial = readInitial()
      /**
       * 判断未知值是否为普通对象。
       * @param v 待判断的值。
       */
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

// 示例报告文档版本 A。
const DOC_A: ReportDocument = {
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text: '版本A' }] }],
}
// 示例报告文档版本 B。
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

/** 验证多个报告编辑器共享主题占用并在页签失活时释放。 */
describe('BUG-294: 多报告编辑器共享 <html theme-mode> 且 KeepAlive 失活释放监听', () => {
  /** 验证多个实例按引用计数维持主题属性并在全部释放后恢复原值。 */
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

  /** 验证页签缓存失活与非激活状态释放主题占用，重新激活后恢复同步。 */
  it('KeepAlive 失活与 workspacePage.active=false 释放 theme-mode，重新激活恢复同步', async () => {
    const show = ref(true)
    const active = ref(true)
    const Host = defineComponent({
      /** 渲染提供页签上下文的缓存容器。 */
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

    show.value = false
    await flushPromises()
    expect(document.documentElement.getAttribute('theme-mode')).toBeNull()

    show.value = true
    await flushPromises()
    expect(document.documentElement.getAttribute('theme-mode')).toBe('light')

    active.value = false
    await flushPromises()
    expect(document.documentElement.getAttribute('theme-mode')).toBeNull()
    wrapper.unmount()
  })
})

/** 验证外部文档先变更再回退时编辑器仍正确同步。 */
describe('BUG-307: 消费 emitted 回显守卫，外部 A -> B -> A 回退不再被静默吞掉', () => {
  /** 验证编辑器发出变更后外部改为另一版本再改回原版本时仍执行同步。 */
  it('编辑器发出 A 后外部改为 B 再改回 A 时，仍向 Umo 同步回 A', async () => {
    const wrapper = mount(ReportEditor, {
      props: { modelValue: DOC_A, title: 'echo-tab' },
    })
    await flushPromises()

    wrapper.vm.insert({
      type: 'metricRef',
      attrs: { expr: '{用电}', precision: 2 },
    })
    await flushPromises()
    const editedDoc =
      wrapper.emitted<[ReportDocument]>('update:modelValue')?.[0]?.[0]
    expect(editedDoc).toBeDefined()
    if (!editedDoc) return

    stubControl.setContent.mockClear()
    await wrapper.setProps({ modelValue: editedDoc })
    await flushPromises()
    expect(stubControl.setContent).not.toHaveBeenCalled()

    await wrapper.setProps({ modelValue: DOC_B })
    await flushPromises()
    expect(stubControl.setContent).toHaveBeenCalledTimes(1)

    await wrapper.setProps({ modelValue: editedDoc })
    await flushPromises()
    expect(stubControl.setContent).toHaveBeenCalledTimes(2)
    expect(wrapper.text()).toContain('{用电}')
    wrapper.unmount()
  })

  /** 验证正文编辑与回显比较均采用零序列化路径，并兼容响应式包装文档。 */
  it('正文更新与父级回显（含 reactive 代理）不触发 JSON.stringify', async () => {
    expect(
      sameCanonicalDocument(
        { type: 'doc', attrs: { a: 1, b: null }, marks: [] },
        { attrs: { a: 1, c: undefined }, type: 'doc' },
      ),
    ).toBe(true)
    expect(sameCanonicalDocument([1, 2], [1])).toBe(false)
    expect(sameCanonicalDocument({ a: 1 }, { b: 1 })).toBe(false)
    expect(sameCanonicalDocument({ a: 1 }, { a: 2 })).toBe(false)
    expect(sameCanonicalDocument({ a: 1 }, 'str')).toBe(false)

    const wrapper = mount(ReportEditor, {
      props: { modelValue: DOC_A, title: 'zero-stringify-tab' },
    })
    await flushPromises()

    const stringifySpy = vi.spyOn(JSON, 'stringify')
    try {
      wrapper.vm.insert({
        type: 'metricRef',
        attrs: { expr: '{电流}', precision: 2 },
      })
      await flushPromises()
      const editedDoc =
        wrapper.emitted<[ReportDocument]>('update:modelValue')?.[0]?.[0]
      expect(editedDoc).toBeDefined()
      if (!editedDoc) return

      stubControl.setContent.mockClear()
      stringifySpy.mockClear()
      await wrapper.setProps({ modelValue: reactive(editedDoc) })
      await flushPromises()
      expect(stubControl.setContent).not.toHaveBeenCalled()
      expect(stringifySpy).not.toHaveBeenCalled()
    } finally {
      stringifySpy.mockRestore()
      wrapper.unmount()
    }
  })
})

/** 验证页面设置同步对非标准纸张、长水印及越界尺寸边距的校验与恢复。 */
describe('BUG-308: Umo 页面设置同步保护长水印与非 A4 纸张，拒绝越界尺寸/边距并可经 PageDialog 修复', () => {
  /** 验证初始化预设纸张对齐、忽略越界与重复事件、保护长水印并限制水印字号。 */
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

    const dicts = wrapper
      .findComponent({ name: 'UmoEditorStub' })
      .props('dicts') as {
      pageSizes?: Array<{ label: string; default?: boolean }>
    }
    expect(dicts.pageSizes?.find((item) => item.default)?.label).toBe('A3')

    const fire = stubControl.emits.get('page-tab')
    expect(fire).toBeDefined()
    if (!fire) return

    fire('changed:pageSize', { pageSize: { width: 29.7, height: 42 } })
    fire('changed:pageSize', { pageSize: { width: 2, height: 99 } })
    fire('changed:pageMargin', {
      pageMargin: { top: -1, bottom: 2, left: 2, right: 2 },
    })
    fire('changed:pageMargin', {
      pageMargin: { top: 2, bottom: 2, left: 11, right: 2 },
    })
    fire('changed:pageWatermark', { pageWatermark: { text: '' } })
    await flushPromises()
    expect(wrapper.emitted('update:page')).toBeUndefined()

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

  /** 验证页面设置对话框切回标准纸张时移除无效自定义宽高并恢复可保存状态。 */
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
