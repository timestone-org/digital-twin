/** @fileoverview 验证编辑器本地草稿的定时落盘、离开守卫与进屏恢复流程。 */
import { flushPromises, mount } from '@vue/test-utils'
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from 'vitest'
import { defineComponent, h, shallowRef, type ShallowRef } from 'vue'
import type { DashboardNodePayload, DashboardPayload } from '@dt/contracts'

import {
  useDashboardEditor,
  type DashboardEditor,
} from '@/composables/useDashboardEditor'
import { writeDraft } from '@/pages/DashboardEditor/scripts/editorDraft'
import { useEditorDraftFlow } from '@/pages/DashboardEditor/scripts/useEditorDraftFlow'
import {
  useEditorMeta,
  type EditorMeta,
} from '@/pages/DashboardEditor/scripts/useEditorMeta'

const guard = vi.hoisted(() => ({
  current: null as (() => Promise<boolean> | boolean) | null,
}))

vi.mock('vue-router', () => ({
  onBeforeRouteUpdate: vi.fn(),
  onBeforeRouteLeave: (fn: () => Promise<boolean> | boolean) => {
    guard.current = fn
  },
}))

const KEY = 'dt.editor.draft.db1' // 测试大屏本地草稿键名

/**
 * 构造测试用大屏载荷。
 * @param over 需要覆盖的大屏字段
 */
function payload(over: Partial<DashboardPayload> = {}): DashboardPayload {
  return {
    id: 'db1',
    projectId: 'p1',
    name: '一号大屏',
    description: null,
    designWidth: 1920,
    designHeight: 1080,
    themeJson: {},
    chromeJson: { card: { radius: 8 } },
    rowVersion: 7,
    schemaVersion: 1,
    isPublic: false,
    createdAt: '',
    updatedAt: 'v-2026',
    nodes: [],
    ...over,
  }
}

/**
 * 构造测试用节点载荷。
 * @param id 节点标识
 */
function node(id: string): DashboardNodePayload {
  return {
    id,
    dashboardId: 'db1',
    parentId: null,
    clientKey: null,
    moduleType: 'demo',
    x: 0,
    y: 0,
    w: 100,
    h: 50,
    zIndex: 0,
    isVisible: true,
    configJson: {},
    createdAt: '',
    updatedAt: '',
    bindings: [],
  }
}

/** 草稿流程测试宿主上下文。 */
interface Harness {
  editor: DashboardEditor
  meta: EditorMeta
  dashboard: ShallowRef<DashboardPayload | null>
  confirmSpy: ReturnType<typeof vi.fn>
  restoreEditorSection: ReturnType<typeof vi.fn>
  setChromeSection: Mock<EditorMeta['setChromeSection']>
  wrapper: ReturnType<typeof mount>
}

/**
 * 挂载草稿流程组合式函数测试宿主。
 * @param confirmAnswer 模拟确认弹窗返回值
 * @param initial 初始大屏载荷
 */
function setup(confirmAnswer = false, initial = payload()): Harness {
  const dashboard = shallowRef<DashboardPayload | null>(initial)
  const confirmSpy = vi.fn(() => Promise.resolve(confirmAnswer))
  const restoreEditorSection = vi.fn()
  let editor!: DashboardEditor
  let meta!: EditorMeta
  let setChromeSection!: Mock<EditorMeta['setChromeSection']>
  const host = defineComponent({
    /** 挂载测试编辑器状态并接入草稿流程。 */
    setup() {
      editor = useDashboardEditor(() => undefined)
      editor.reset([node('a')])
      meta = useEditorMeta(dashboard)
      setChromeSection = vi.fn(meta.setChromeSection)
      useEditorDraftFlow({
        editor,
        dashboard,
        meta: { ...meta, setChromeSection },
        restoreEditorSection,
        confirm: { ask: confirmSpy },
      })
      return () => h('div')
    },
  })
  const wrapper = mount(host)
  return {
    editor,
    meta,
    dashboard,
    confirmSpy,
    restoreEditorSection,
    setChromeSection,
    wrapper,
  }
}

/** 读取当前存储的本地草稿记录。 */
function storedDraft(): {
  nodes: DashboardNodePayload[]
  meta: { name: string; themeJson: Record<string, unknown> } | null
  basedOnUpdatedAt: string
} | null {
  const raw = localStorage.getItem(KEY)
  if (raw === null) return null
  return JSON.parse(raw) as ReturnType<typeof storedDraft>
}

beforeEach(() => {
  vi.useFakeTimers()
  guard.current = null
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  localStorage.clear()
})

/** 验证脏状态下的定时本地草稿写入行为。 */
describe('定时落盘', () => {
  /** 验证仅修改主题也会触发定时草稿落盘。 */
  it('只改主题也会定时写入本地草稿', () => {
    const ctx = setup()
    ctx.meta.setTheme('light')

    vi.advanceTimersByTime(10_000)

    expect(storedDraft()?.meta?.themeJson).toEqual({ __base: 'light' })
    ctx.wrapper.unmount()
  })

  /** 验证双轴均干净时定时任务不写入草稿。 */
  it('两轴都干净时到点也不写', () => {
    const ctx = setup()

    vi.advanceTimersByTime(10_000)

    expect(storedDraft()).toBeNull()
    ctx.wrapper.unmount()
  })

  /** 验证布局脏时按周期写入包含节点、元数据与基版本的草稿。 */
  it('布局脏着每 10 秒落一次，草稿带上节点、元数据与基版本', () => {
    const ctx = setup()
    ctx.editor.apply((nodes) => [...nodes, node('b')])

    vi.advanceTimersByTime(10_000)

    const draft = storedDraft()
    expect(draft?.nodes.map((item) => item.id)).toEqual(['a', 'b'])
    expect(draft?.basedOnUpdatedAt).toBe('v-2026')
    expect(draft?.meta?.name).toBe('一号大屏')
    ctx.wrapper.unmount()
  })

  /** 验证仅元数据轴脏时同样触发草稿写入。 */
  it('只有元数据轴脏也落盘——丢 meta 的旧草稿缺陷不再回来', () => {
    const ctx = setup()
    ctx.meta.setField('name', '改过的名字')

    vi.advanceTimersByTime(10_000)

    expect(storedDraft()?.meta?.name).toBe('改过的名字')
    ctx.wrapper.unmount()
  })
})

/** 验证关闭页面与组件卸载时的草稿保护行为。 */
describe('关页与卸载', () => {
  /** 验证脏状态下关页会先保存草稿并阻止默认卸载。 */
  it('脏着关页：先落草稿，再 preventDefault 让浏览器问一句', () => {
    const ctx = setup()
    ctx.editor.apply((nodes) => [...nodes, node('b')])

    const event = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(event)

    expect(event.defaultPrevented).toBe(true)
    expect(storedDraft()).not.toBeNull()
    ctx.wrapper.unmount()
  })

  /** 验证干净状态下关页不阻止关闭且不写入草稿。 */
  it('干净时关页不拦', () => {
    const ctx = setup()

    const event = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(event)

    expect(event.defaultPrevented).toBe(false)
    expect(storedDraft()).toBeNull()
    ctx.wrapper.unmount()
  })

  /** 验证组件卸载时补写一次本地草稿。 */
  it('卸载时落一次盘（路由切走的兜底）', () => {
    const ctx = setup()
    ctx.editor.apply((nodes) => [...nodes, node('b')])

    ctx.wrapper.unmount()

    expect(storedDraft()?.nodes).toHaveLength(2)
  })
})

/** 验证路由离开守卫的放行与确认拦截逻辑。 */
describe('离开守卫', () => {
  /** 验证干净状态下直接放行且不弹出确认。 */
  it('干净时放行，不弹确认', async () => {
    const ctx = setup()

    expect(guard.current).not.toBeNull()
    expect(await guard.current?.()).toBe(true)
    expect(ctx.confirmSpy).not.toHaveBeenCalled()
    ctx.wrapper.unmount()
  })

  /** 验证脏状态下先落草稿再弹确认并在取消时拦截离开。 */
  it('脏着先落草稿再弹危险确认「离开编辑器 / 仍要离开」，拒绝即拦下', async () => {
    const ctx = setup()
    ctx.editor.apply((nodes) => [...nodes, node('b')])

    expect(await guard.current?.()).toBe(false)

    expect(storedDraft()).not.toBeNull()
    expect(ctx.confirmSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        title: '离开编辑器',
        confirmText: '保留草稿并离开',
        danger: true,
      }),
    )
    ctx.wrapper.unmount()
  })

  /** 验证仅元数据轴脏时同样触发离开守卫拦截。 */
  it('元数据轴脏同样触发守卫', async () => {
    const ctx = setup()
    ctx.meta.setField('designWidth', 2560)

    expect(await guard.current?.()).toBe(false)
    expect(ctx.confirmSpy).toHaveBeenCalledTimes(1)
    ctx.wrapper.unmount()
  })
})

/** 验证进入编辑器时的草稿提示与恢复行为。 */
describe('进屏恢复', () => {
  /**
   * 预置本地草稿记录供恢复测试使用。
   * @param over 需要覆盖的草稿元数据字段
   */
  function seedDraft(
    over: {
      name?: string
      chromeJson?: Record<string, unknown>
      themeJson?: Record<string, unknown>
    } = {},
  ): void {
    writeDraft('db1', 'v-2026', [node('x'), node('y')], {
      name: over.name ?? '草稿里的名字',
      description: '草稿描述',
      designWidth: 2560,
      designHeight: 1440,
      themeJson: over.themeJson ?? {},
      chromeJson: over.chromeJson ?? {
        card: { radius: 20 },
        editor: { snap: { mode: 'px', step: 10 } },
      },
    })
  }

  /** 验证确认恢复后主题配置按草稿内容还原。 */
  it.each([{ __base: 'light', custom: { accent: 'kept' } }, {}])(
    '接受恢复后主题袋还原为 %j',
    async (themeJson) => {
      seedDraft({ themeJson })
      const ctx = setup(true, payload({ themeJson: { __base: 'dark-tech' } }))
      await flushPromises()

      expect(ctx.meta.draft.value?.themeJson).toEqual(themeJson)
      expect(ctx.meta.toPatch()?.themeJson).toEqual(themeJson)
      ctx.wrapper.unmount()
    },
  )

  /** 验证恢复缺少主题字段的旧草稿时保留服务端主题。 */
  it('恢复缺少主题字段的旧 v2 草稿时保留服务端主题和旧布局', async () => {
    localStorage.setItem(
      KEY,
      JSON.stringify({
        version: 2,
        basedOnUpdatedAt: 'v-2026',
        nodes: [node('legacy')],
        meta: {
          name: '旧草稿',
          description: null,
          designWidth: 1920,
          designHeight: 1080,
          chromeJson: {},
        },
      }),
    )
    const ctx = setup(true, payload({ themeJson: { __base: 'light' } }))
    await flushPromises()

    expect(ctx.editor.nodes.value.map((item) => item.id)).toEqual(['legacy'])
    expect(ctx.meta.draft.value?.name).toBe('旧草稿')
    expect(ctx.meta.draft.value?.themeJson).toEqual({ __base: 'light' })
    ctx.wrapper.unmount()
  })

  /** 验证确认恢复后布局整体回填可一步撤销且元数据逐段恢复。 */
  it('接受恢复：布局一次 apply（可一步撤销回加载态），元数据逐段回灌', async () => {
    seedDraft()
    const ctx = setup(true)
    await flushPromises()

    expect(ctx.confirmSpy).toHaveBeenCalledWith(
      expect.objectContaining({ title: '恢复本地草稿', danger: false }),
    )
    expect(ctx.editor.nodes.value.map((item) => item.id)).toEqual(['x', 'y'])
    expect(ctx.editor.canUndo.value).toBe(true)

    ctx.editor.undo()
    expect(ctx.editor.nodes.value.map((item) => item.id)).toEqual(['a'])

    expect(ctx.meta.draft.value).toMatchObject({
      name: '草稿里的名字',
      description: '草稿描述',
      designWidth: 2560,
      designHeight: 1440,
    })
    expect(ctx.meta.draft.value?.chromeJson.card).toEqual({ radius: 20 })
    ctx.wrapper.unmount()
  })

  /** 验证编辑器分节经由专用恢复回调处理而非直接写入配置。 */
  it('editor 段（吸附/栅格）不直写 chromeJson，走归一化回灌口', async () => {
    seedDraft()
    const ctx = setup(true)
    await flushPromises()

    expect(ctx.restoreEditorSection).toHaveBeenCalledWith({
      snap: { mode: 'px', step: 10 },
    })
    expect(ctx.setChromeSection).not.toHaveBeenCalledWith(
      'editor',
      expect.anything(),
    )
    ctx.wrapper.unmount()
  })

  /** 验证内容相同的分节跳过写入以避免虚假脏状态。 */
  it('段同构时跳写：card 段与当前一致就不动它，不造假脏', async () => {
    seedDraft({ chromeJson: { card: { radius: 8 } } })
    const ctx = setup(true)
    await flushPromises()

    expect(ctx.setChromeSection).not.toHaveBeenCalled()
    ctx.wrapper.unmount()
  })

  /** 验证拒绝恢复时清除草稿并保持原文档状态。 */
  it('拒绝恢复即清草稿，文档保持加载态', async () => {
    seedDraft()
    const ctx = setup(false)
    await flushPromises()

    expect(localStorage.getItem(KEY)).toBeNull()
    expect(ctx.editor.nodes.value.map((item) => item.id)).toEqual(['a'])
    ctx.wrapper.unmount()
  })

  /** 验证切换到另一张大屏时会重新检测并提议恢复其草稿。 */
  it('换一张大屏时对新屏再提议一次', async () => {
    const ctx = setup(true)
    await flushPromises()
    expect(ctx.confirmSpy).not.toHaveBeenCalled()

    writeDraft('db2', 'v-2', [node('z')], null)
    ctx.dashboard.value = payload({ id: 'db2', updatedAt: 'v-2' })
    await flushPromises()

    expect(ctx.confirmSpy).toHaveBeenCalledTimes(1)
    expect(ctx.editor.nodes.value.map((item) => item.id)).toEqual(['z'])
    ctx.wrapper.unmount()
  })

  /** 验证确认恢复期间切换大屏或卸载时放弃旧草稿恢复。 */
  it('恢复确认期间切走大屏或卸载时放弃旧屏恢复，不污染新屏也不误删旧草稿', async () => {
    seedDraft({ name: '旧屏草稿名' })
    let resolveConfirm: ((answer: boolean) => void) | undefined
    const dashboard = shallowRef<DashboardPayload | null>(payload())
    const confirmSpy = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          resolveConfirm = resolve
        }),
    )
    let editor!: DashboardEditor
    let meta!: EditorMeta
    const host = defineComponent({
      /** 挂载测试编辑器状态并接入异步确认草稿流程。 */
      setup() {
        editor = useDashboardEditor(() => undefined)
        editor.reset([node('a')])
        meta = useEditorMeta(dashboard)
        useEditorDraftFlow({
          editor,
          dashboard,
          meta,
          restoreEditorSection: vi.fn(),
          confirm: { ask: confirmSpy },
        })
        return () => h('div')
      },
    })
    const wrapper = mount(host)
    await flushPromises()

    dashboard.value = payload({
      id: 'db2',
      name: '二号大屏',
      updatedAt: 'v-new',
    })
    editor.reset([node('b')])
    await flushPromises()

    resolveConfirm?.(true)
    await flushPromises()

    expect(editor.nodes.value.map((item) => item.id)).toEqual(['b'])
    expect(meta.draft.value?.name).toBe('二号大屏')
    expect(localStorage.getItem(KEY)).not.toBeNull()
    wrapper.unmount()
  })
})
