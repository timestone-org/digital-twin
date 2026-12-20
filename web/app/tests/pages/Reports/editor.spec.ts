/** @fileoverview Umo Editor 壳的业务节点、正文回填与只读接线。 */
import { flushPromises, mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import type { ReportDocument } from '@dt/contracts'
import type { PropType } from 'vue'

vi.mock('@umoteam/editor/style', () => ({ default: '' }))

const umo = vi.hoisted(() => ({
  emit: null as ((event: string, payload?: unknown) => void) | null,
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
      toolbar: { type: Object, default: () => ({}) },
      page: { type: Object, default: () => ({}) },
      disableExtensions: { type: Array, default: () => [] },
      extensions: { type: Array, default: () => [] },
      onSave: { type: Function, default: null },
    },
    emits: [
      'created',
      'changed:pageSize',
      'changed:pageOrientation',
      'changed:pageMargin',
      'changed:pageWatermark',
    ],
    /**
     * 初始化编辑器测试替身并暴露操作接口。
     * @param props 组件属性。
     * @param ctx 组件上下文，含 emit 与 expose。
     */
    setup(props, { emit, expose }) {
      /** 读取初始文档内容字段。 */
      const initialDocument = () => props.document['content']
      const initial = initialDocument()
      /**
       * 判断值是否为非数组对象记录。
       * @param value 待检查的值。
       */
      const isRecord = (value: unknown): value is Record<string, unknown> =>
        value !== null && typeof value === 'object' && !Array.isArray(value)
      const document = ref<Record<string, unknown>>(
        isRecord(initial) ? initial : { type: 'doc' },
      )
      let pending: Record<string, unknown> | null = null
      let onUpdate:
        | ((event: {
            transaction: { docChanged: boolean }
            appendedTransactions: []
          }) => void)
        | undefined
      const chain = {
        focus: () => chain,
        insertContent: (node: Record<string, unknown>) => {
          pending = node
          return chain
        },
        run: () => {
          if (pending) {
            const content = Array.isArray(document.value['content'])
              ? document.value['content']
              : []
            document.value = {
              ...document.value,
              content: [...content, pending],
            }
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
        getJSON: () => document.value,
        setContent: (next: Record<string, unknown>) => {
          document.value = next
        },
        setReadOnly: () => undefined,
        setPage: umo.setPage,
        setWatermark: umo.setWatermark,
      })
      umo.emit = emit as (event: string, payload?: unknown) => void
      onMounted(() =>
        emit('created', {
          editor: {
            chain: () => chain,
            on: (_event: 'update', listener: typeof onUpdate) => {
              onUpdate = listener
            },
            off: () => {
              onUpdate = undefined
            },
          },
        }),
      )
      return () =>
        h('div', { class: 'umo-stub' }, JSON.stringify(document.value))
    },
  })
  return { UmoEditor, default: UmoEditor }
})

const ReportEditor = (
  await import('@/pages/Reports/Editor/components/ReportEditor.vue')
).default

const blank: ReportDocument = { type: 'doc', content: [{ type: 'paragraph' }] }

/**
 * 将未知值安全收窄为对象记录。
 * @param value 待转换的值。
 */
function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

/**
 * 判断未知值是否为可调用的保存回调。
 * @param value 待检查的值。
 */
function isSaveHandler(value: unknown): value is () => Promise<unknown> {
  return typeof value === 'function'
}

/** 报告编辑器组件接线测试集。 */
describe('报告编辑器', () => {
  /** 验证使用 Umo 编辑器并插入可保存的业务节点。 */
  it('使用 Umo 并插入可保存的业务 AST', async () => {
    const wrapper = mount(ReportEditor, { props: { modelValue: blank } })
    await flushPromises()
    wrapper.vm.insert({
      type: 'metricRef',
      attrs: { expr: '{本期}', precision: 2 },
    })
    await flushPromises()
    expect(JSON.stringify(wrapper.emitted('update:modelValue'))).toContain(
      'metricRef',
    )
    expect(wrapper.text()).toContain('{本期}')
    const umo = wrapper.findComponent({ name: 'UmoEditorStub' })
    expect(umo.props('toolbar')).toEqual({
      showSaveLabel: false,
      menus: ['base', 'insert', 'table', 'tools', 'page', 'view'],
    })
    expect(umo.props('disableExtensions')).toEqual(
      expect.arrayContaining(['share', 'export-pdf', 'diagrams', 'reset']),
    )
    wrapper.unmount()
  })

  /** 验证只读状态与外部正文更新均同步到编辑器。 */
  it('只读状态与外部正文更新都传给 Umo', async () => {
    const wrapper = mount(ReportEditor, {
      props: { modelValue: blank, disabled: true },
    })
    await flushPromises()
    const documentOptions = record(
      wrapper.findComponent({ name: 'UmoEditorStub' }).props('document'),
    )
    expect(documentOptions['readOnly']).toBe(true)
    await wrapper.setProps({
      modelValue: {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [{ type: 'text', text: '已保存内容' }],
          },
        ],
      },
    })
    await flushPromises()
    expect(wrapper.text()).toContain('已保存内容')
    wrapper.unmount()
  })

  /** 验证不会将 Word 专用水印旋转角传给编辑器。 */
  it('不把 Word 专用的水印旋转角下发给 Umo', async () => {
    const wrapper = mount(ReportEditor, {
      props: {
        modelValue: blank,
        page: {
          watermark: { text: '内部', font_size_pt: 12, rotation: -30 },
        },
      },
    })
    await flushPromises()
    const page = record(
      wrapper.findComponent({ name: 'UmoEditorStub' }).props('page'),
    )
    expect(record(page['watermark'])).toEqual(
      expect.objectContaining({ text: '内部', fontSize: 16 }),
    )
    expect(record(page['watermark'])).not.toHaveProperty('rotate')
    wrapper.unmount()
  })

  /** 验证编辑器页面设置事件会换算并合并回报告契约。 */
  it('把 Umo 页面设置换算并合并到报告契约', async () => {
    const wrapper = mount(ReportEditor, {
      props: {
        modelValue: blank,
        page: {
          orientation: 'portrait',
          margins_cm: { top: 1, bottom: 2, left: 3, right: 4 },
          watermark: { text: '内部', font_size_pt: 12, rotation: -30 },
        },
      },
    })
    await flushPromises()
    expect(
      wrapper.findComponent({ name: 'UmoEditorStub' }).props('page'),
    ).toEqual(
      expect.objectContaining({
        defaultOrientation: 'portrait',
        defaultMargin: { top: 1, bottom: 2, left: 3, right: 4 },
      }),
    )
    umo.emit?.('changed:pageSize', { pageSize: { width: 29.7, height: 42 } })
    umo.emit?.('changed:pageOrientation', { pageOrientation: 'landscape' })
    umo.emit?.('changed:pageMargin', {
      pageMargin: { top: 2, bottom: 2, left: 2.5, right: 2.5 },
    })
    umo.emit?.('changed:pageWatermark', {
      pageWatermark: { text: '机密', fontSize: 20 },
    })
    const updates = wrapper.emitted('update:page')
    expect(updates?.at(-1)?.[0]).toEqual({
      orientation: 'landscape',
      size: 'A3',
      width_cm: 29.7,
      height_cm: 42,
      margins_cm: { top: 2, bottom: 2, left: 2.5, right: 2.5 },
      watermark: { text: '机密', font_size_pt: 15, rotation: -30 },
    })
    wrapper.unmount()
  })

  /** 验证编辑器内保存动作复用页面保存回调。 */
  it('编辑器内保存与页面保存共用同一回调', async () => {
    const saveDocument = vi.fn().mockResolvedValue(true)
    const wrapper = mount(ReportEditor, {
      props: { modelValue: blank, saveDocument },
    })
    await flushPromises()
    const onSave: unknown = wrapper
      .findComponent({ name: 'UmoEditorStub' })
      .props('onSave')
    expect(isSaveHandler(onSave)).toBe(true)
    if (!isSaveHandler(onSave)) return
    await expect(onSave()).resolves.toEqual({
      status: 'success',
      showMessage: false,
    })
    expect(saveDocument).toHaveBeenCalledOnce()
    wrapper.unmount()
  })

  /** 验证保存快捷键触发页面保存回调。 */
  it.each([{ ctrlKey: true }, { metaKey: true }])(
    '在编辑器中按保存快捷键时使用页面的保存回调（%j）',
    async (modifier) => {
      const saveDocument = vi
        .fn<() => Promise<boolean>>()
        .mockResolvedValue(true)
      const wrapper = mount(ReportEditor, {
        props: { modelValue: blank, saveDocument },
      })
      try {
        await wrapper
          .get('.umo-stub')
          .trigger('keydown', { key: 's', ...modifier })
        await flushPromises()

        expect(saveDocument).toHaveBeenCalledOnce()
      } finally {
        wrapper.unmount()
      }
    },
  )

  /** 验证普通按键、长按重复与只读状态不触发保存。 */
  it('普通输入、重复按键与只读正文不会触发保存', async () => {
    const saveDocument = vi.fn<() => Promise<boolean>>().mockResolvedValue(true)
    const wrapper = mount(ReportEditor, {
      props: { modelValue: blank, saveDocument },
    })
    try {
      const editor = wrapper.get('.umo-stub')
      await editor.trigger('keydown', { key: 's' })
      await editor.trigger('keydown', { key: 's', ctrlKey: true, repeat: true })
      await wrapper.setProps({ disabled: true })
      await editor.trigger('keydown', { key: 's', ctrlKey: true })
      await flushPromises()

      expect(saveDocument).not.toHaveBeenCalled()
    } finally {
      wrapper.unmount()
    }
  })

  /** 验证水印颜色取自固定纸张墨色变量。 */
  it('水印颜色从固定纸张墨色 token 取值', async () => {
    document.documentElement.style.setProperty(
      '--fx-const-ink',
      'rgb(31 35 40)',
    )
    const wrapper = mount(ReportEditor, { props: { modelValue: blank } })
    await flushPromises()
    const page = record(
      wrapper.findComponent({ name: 'UmoEditorStub' }).props('page'),
    )
    const watermark = record(page['watermark'])
    expect(watermark['fontColor']).toBe('rgb(31 35 40)')
    wrapper.unmount()
    document.documentElement.style.removeProperty('--fx-const-ink')
  })

  /** 验证外部更新页面设置时会同步至编辑器纸面。 */
  it('⚠ 页面设置从外面改（页面设置弹窗、助手）要推给 Umo 的纸面', async () => {
    umo.setPage.mockClear()
    umo.setWatermark.mockClear()
    const wrapper = mount(ReportEditor, {
      props: { modelValue: blank, page: { orientation: 'portrait' } },
    })
    await flushPromises()
    await wrapper.setProps({
      page: {
        orientation: 'landscape',
        margins_cm: { top: 2, bottom: 2, left: 2, right: 2 },
        watermark: { text: '审计' },
      },
    })
    await flushPromises()
    expect(umo.setPage).toHaveBeenCalledWith({
      orientation: 'landscape',
      margin: { top: 2, bottom: 2, left: 2, right: 2 },
    })
    expect(umo.setWatermark).toHaveBeenCalledWith(
      expect.objectContaining({ text: '审计' }),
    )
    wrapper.unmount()
  })

  /** 验证超长水印不会下发编辑器且不会被异常回流清空。 */
  it('⚠ 超过 Umo 上限的水印不推给 Umo，也不被它的半截回流清掉', async () => {
    umo.setWatermark.mockReset()
    umo.setWatermark.mockImplementation((options: { text?: string }) => {
      umo.emit?.('changed:pageWatermark', { pageWatermark: { alpha: 0.2 } })
      if ((options.text ?? '').length > 30) throw new Error('too long')
    })
    const longText =
      '本报告仅供内部审阅使用，未经许可不得外传或转载，违者追究相关责任'
    const wrapper = mount(ReportEditor, {
      props: { modelValue: blank, page: { orientation: 'portrait' } },
    })
    await flushPromises()
    await wrapper.setProps({
      page: { orientation: 'landscape', watermark: { text: longText } },
    })
    await flushPromises()
    const pages = wrapper.emitted('update:page') ?? []
    expect(pages.some(([page]) => record(page)['watermark'] === null)).toBe(
      false,
    )
    expect(umo.setPage).toHaveBeenCalled()
    umo.setWatermark.mockReset()
    wrapper.unmount()
  })

  /** 验证编辑器自身触发的页面设置变更不会反向重复下发。 */
  it('Umo 自己工具栏改的页面设置回流时不再反推一遍', async () => {
    umo.setPage.mockClear()
    const wrapper = mount(ReportEditor, {
      props: { modelValue: blank, page: { orientation: 'portrait' } },
    })
    await flushPromises()
    umo.emit?.('changed:pageOrientation', { pageOrientation: 'landscape' })
    expect(wrapper.emitted('update:page')?.at(-1)?.[0]).toEqual({
      orientation: 'landscape',
    })
    await wrapper.setProps({ page: { orientation: 'landscape' } })
    await flushPromises()
    expect(umo.setPage).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  /** 验证未改正文时触发的变更事件不会产生未保存修改。 */
  it('⚠ 只读切换等引起的 changed 不改正文时不回写，不平白变成「有未保存修改」', async () => {
    const saved: ReportDocument = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          attrs: { textAlign: null },
          content: [{ type: 'text', text: '本月', marks: [] }],
        },
      ],
    }
    const wrapper = mount(ReportEditor, { props: { modelValue: saved } })
    await flushPromises()
    umo.emit?.('changed')
    await flushPromises()
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    wrapper.unmount()
  })
})
