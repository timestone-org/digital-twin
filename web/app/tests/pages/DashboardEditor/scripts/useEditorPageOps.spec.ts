/**
 * @fileoverview 契约：批量显隐从页面口一路写**全部选中集**（不再只写主选中），
 * 面板改几何按「恰好一维在变」推断维度键（改 X 再改 W 各成一笔），
 * 且工厂装配时挂上离开守卫与挑点 Esc 出口。
 */
import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, ref, shallowRef } from 'vue'
import type {
  DashboardNodePayload,
  DashboardPayload,
  ModuleManifest,
} from '@dt/contracts'
import { computed } from 'vue'

import type { DashboardDoc } from '@/composables/useDashboardDoc'
import {
  useDashboardEditor,
  type DashboardEditor,
} from '@/composables/useDashboardEditor'
import {
  readDraft,
  writeDraft,
} from '@/pages/DashboardEditor/scripts/editorDraft'
import { createEditorActions } from '@/pages/DashboardEditor/scripts/editorActions'
import { createArrangeActions } from '@/pages/DashboardEditor/scripts/editorArrange'
import {
  createEditorPageOps,
  type EditorPageOps,
} from '@/pages/DashboardEditor/scripts/useEditorPageOps'
import {
  useEditorMeta,
  type EditorMeta,
} from '@/pages/DashboardEditor/scripts/useEditorMeta'

const guard = vi.hoisted(() => ({ current: null as (() => unknown) | null }))

vi.mock('vue-router', () => ({
  onBeforeRouteUpdate: vi.fn(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  onBeforeRouteLeave: (fn: () => unknown) => {
    guard.current = fn
  },
}))

const MANIFEST: ModuleManifest = {
  type: 'demo',
  displayName: '演示',
  category: '演示',
  defaultSize: { width: 100, height: 50 },
  configSchema: [],
  bindings: [],
  component: () => Promise.resolve({ default: {} }),
}

function payload(): DashboardPayload {
  return {
    id: 'db1',
    projectId: 'p1',
    name: '一号大屏',
    description: null,
    designWidth: 1920,
    designHeight: 1080,
    themeJson: {},
    chromeJson: {},
    rowVersion: 7,
    schemaVersion: 1,
    isPublic: false,
    createdAt: '',
    updatedAt: 'v-1',
    nodes: [],
  }
}

function node(
  id: string,
  over: Partial<DashboardNodePayload> = {},
): DashboardNodePayload {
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
    ...over,
  }
}

function fakeDoc(): DashboardDoc {
  return {
    dashboard: shallowRef<DashboardPayload | null>(payload()),
    loading: ref(false),
    saving: ref(false),
    resourceVersion: 0,
    error: ref<string | null>(null),
    conflict: ref<string | null>(null),
    load: vi.fn(() => Promise.resolve(null)),
    save: vi.fn(() => Promise.resolve(null)),
    saveMeta: vi.fn(() => Promise.resolve(null)),
    dispose: vi.fn(),
  }
}

interface Harness {
  editor: DashboardEditor
  meta: EditorMeta
  file: DashboardDoc
  ops: EditorPageOps
  picking: ReturnType<typeof ref<string | null>>
  toast: { error: ReturnType<typeof vi.fn>; success: ReturnType<typeof vi.fn> }
  confirm: { ask: ReturnType<typeof vi.fn> }
  captureThumbnail: ReturnType<typeof vi.fn>
  wrapper: ReturnType<typeof mount>
}

function setup(
  nodes: DashboardNodePayload[],
  manifest?: ModuleManifest,
  targetDashboardId = 'db1',
): Harness {
  const captureThumbnail = vi.fn(() => Promise.resolve())
  const picking = ref<string | null>(null)
  const file = fakeDoc()
  let editor!: DashboardEditor
  let meta!: EditorMeta
  let ops!: EditorPageOps
  const toast = { error: vi.fn(), success: vi.fn() }
  const confirm = { ask: vi.fn(() => Promise.resolve(false)) }
  const host = defineComponent({
    setup() {
      editor = useDashboardEditor(() => MANIFEST)
      editor.reset(nodes)
      meta = useEditorMeta(file.dashboard)
      const actions = createEditorActions({
        editor,
        dashboardId: () => targetDashboardId,
        getManifest: () => MANIFEST,
        design: () => ({ width: 1920, height: 1080 }),
      })
      const arrange = createArrangeActions({
        editor,
        getManifest: () => MANIFEST,
        design: () => ({ width: 1920, height: 1080 }),
        steps: () => ({ x: 10, y: 10 }),
        dashboardId: () => targetDashboardId,
        chrome: {
          rules: computed(() => []),
          setInteractions: vi.fn(),
          setSnap: vi.fn(),
          setGrid: vi.fn(),
        },
        notify: vi.fn(),
      })
      ops = createEditorPageOps({
        captureThumbnail,
        editor,
        actions,
        arrange,
        file,
        meta,
        confirm,
        toast,
        dashboardId: () => targetDashboardId,
        pickingFieldKey: picking,
        getManifest: () => manifest,
      })
      return () => h('div')
    },
  })
  const wrapper = mount(host)
  return {
    editor,
    meta,
    file,
    ops,
    picking,
    toast,
    confirm,
    captureThumbnail,
    wrapper,
  }
}

beforeEach(() => {
  guard.current = null
})

afterEach(() => {
  localStorage.clear()
  vi.restoreAllMocks()
})

describe('重新加载', () => {
  // ⚠ 重新加载会用服务器版本整份盖掉画布与撤销栈：有未保存改动时必须先问
  it('有未保存改动时先确认，取消就什么都不丢', async () => {
    const ctx = setup([node('a')])
    ctx.meta.setTheme('light')

    expect(await ctx.ops.confirmReload()).toBe(false)
    expect(ctx.confirm.ask).toHaveBeenCalledTimes(1)
    ctx.wrapper.unmount()
  })

  it('没有未保存改动时不问，直接放行', async () => {
    const ctx = setup([node('a')])

    expect(await ctx.ops.confirmReload()).toBe(true)
    expect(ctx.confirm.ask).not.toHaveBeenCalled()
    ctx.wrapper.unmount()
  })

  it.each([{ __base: 'cobalt-deep' }, {}])(
    '同一大屏重载采用服务器主题 %j，并清除未保存主题和布局',
    async (themeJson) => {
      const ctx = setup([node('a')])
      ctx.meta.setTheme('light')
      ctx.editor.select('a')
      ctx.ops.toggleSelectedVisible(false)
      const loaded = {
        ...payload(),
        themeJson,
        nodes: [node('server')],
        rowVersion: 8,
        updatedAt: 'v-2',
      }
      vi.mocked(ctx.file.load).mockImplementationOnce(() => {
        ctx.file.dashboard.value = loaded
        return Promise.resolve(loaded)
      })

      await ctx.ops.reload()

      expect(ctx.file.load).toHaveBeenCalledWith('db1', {
        retainCurrentOnError: true,
      })
      expect(ctx.meta.draft.value?.themeJson).toEqual(themeJson)
      expect(ctx.meta.isDirty.value).toBe(false)
      expect(ctx.meta.toPatch()).toBeNull()
      expect(ctx.editor.nodes.value.map((item) => item.id)).toEqual(['server'])
      expect(ctx.editor.isDirty.value).toBe(false)
      ctx.wrapper.unmount()
    },
  )

  it('重新加载失败时保留未保存主题', async () => {
    const ctx = setup([node('a')])
    ctx.meta.setTheme('light')
    vi.mocked(ctx.file.load).mockImplementationOnce((_id, options) => {
      if (options?.retainCurrentOnError !== true) {
        ctx.file.dashboard.value = null
      }
      return Promise.resolve(null)
    })

    await ctx.ops.reload()

    expect(ctx.meta.draft.value?.themeJson).toEqual({ __base: 'light' })
    expect(ctx.meta.isDirty.value).toBe(true)
    expect(ctx.editor.nodes.value.map((item) => item.id)).toEqual(['a'])
    ctx.wrapper.unmount()
  })

  it('切换到另一张屏失败时不保留旧屏，避免新地址显示旧内容', async () => {
    const ctx = setup([node('a')], undefined, 'db2')
    vi.mocked(ctx.file.load).mockImplementationOnce((_id, options) => {
      if (options?.retainCurrentOnError !== true) {
        ctx.file.dashboard.value = null
      }
      return Promise.resolve(null)
    })

    await ctx.ops.reload()

    expect(ctx.file.load).toHaveBeenCalledWith('db2', {
      retainCurrentOnError: false,
    })
    expect(ctx.file.dashboard.value).toBeNull()
    ctx.wrapper.unmount()
  })
})

describe('批量显隐', () => {
  it('写的是整个选中集，一步撤销全体退回', () => {
    const ctx = setup([node('a'), node('b'), node('c')])
    ctx.editor.setSelection(['a', 'b'])

    ctx.ops.toggleSelectedVisible(false)

    const visibles = ctx.editor.nodes.value.map((item) => item.isVisible)
    expect(visibles).toEqual([false, false, true])

    ctx.editor.undo()
    expect(ctx.editor.nodes.value.every((item) => item.isVisible)).toBe(true)
    ctx.wrapper.unmount()
  })

  it('单选时就是主选中一个', () => {
    const ctx = setup([node('a'), node('b')])
    ctx.editor.select('a')

    ctx.ops.toggleSelectedVisible(false)

    expect(ctx.editor.nodes.value.map((item) => item.isVisible)).toEqual([
      false,
      true,
    ])
    ctx.wrapper.unmount()
  })

  it('全体已是目标值时不置脏不记撤销', () => {
    const ctx = setup([node('a'), node('b')])
    ctx.editor.setSelection(['a', 'b'])

    ctx.ops.toggleSelectedVisible(true)

    expect(ctx.editor.isDirty.value).toBe(false)
    expect(ctx.editor.canUndo.value).toBe(false)
    ctx.wrapper.unmount()
  })
})

describe('面板改几何的维度推断', () => {
  it('恰好一维在变时按维度并笔：改 X 再改 W 各成一笔', () => {
    const ctx = setup([node('a')])
    ctx.editor.select('a')

    ctx.ops.changeSelectedGeometry({ x: 30, y: 0, w: 100, h: 50 }, true)
    ctx.ops.changeSelectedGeometry({ x: 30, y: 0, w: 200, h: 50 }, true)

    ctx.editor.undo()
    expect(ctx.editor.nodes.value[0]).toMatchObject({ x: 30, w: 100 })
    ctx.editor.undo()
    expect(ctx.editor.nodes.value[0]).toMatchObject({ x: 0, w: 100 })
    ctx.wrapper.unmount()
  })

  it('多维同时变（拖拽路径）不细分维度，连续帧并成一笔', () => {
    const ctx = setup([node('a')])
    ctx.editor.select('a')

    ctx.ops.changeSelectedGeometry({ x: 10, y: 10, w: 100, h: 50 }, true)
    ctx.ops.changeSelectedGeometry({ x: 20, y: 20, w: 100, h: 50 }, true)

    ctx.editor.undo()
    expect(ctx.editor.nodes.value[0]).toMatchObject({ x: 0, y: 0 })
    ctx.wrapper.unmount()
  })

  it('没选中时什么也不做', () => {
    const ctx = setup([node('a')])

    ctx.ops.changeSelectedGeometry({ x: 9, y: 9, w: 9, h: 9 }, false)

    expect(ctx.editor.isDirty.value).toBe(false)
    ctx.wrapper.unmount()
  })
})

describe('装配', () => {
  it('工厂挂上离开守卫（草稿流装在页面操作组里）', () => {
    const ctx = setup([node('a')])

    expect(guard.current).not.toBeNull()
    ctx.wrapper.unmount()
  })

  it('挑点面板开着时 Esc 先关它并报告已消费，关完再按不消费', () => {
    const ctx = setup([node('a')])
    ctx.picking.value = 'field-1'

    expect(ctx.ops.consumePicker()).toBe(true)
    expect(ctx.picking.value).toBeNull()
    expect(ctx.ops.consumePicker()).toBe(false)
    ctx.wrapper.unmount()
  })
})

describe('保存前配置校验', () => {
  it('任一节点跨字段配置无效时阻断两条保存轴并提示节点', async () => {
    const ctx = setup([node('a', { configJson: { min: 10, max: 5 } })], {
      ...MANIFEST,
      displayName: '仪表',
      configSchema: [],
      validateConfig: (config) =>
        Number(config.max) > Number(config.min) ? [] : ['上限必须大于下限'],
    })
    ctx.editor.select('a')
    ctx.ops.toggleSelectedVisible(false)

    const outcome = await ctx.ops.save()

    expect(outcome).toEqual({
      isSaved: false,
      message: '配置无效：仪表：上限必须大于下限',
    })
    expect(ctx.file.save).not.toHaveBeenCalled()
    expect(ctx.file.saveMeta).not.toHaveBeenCalled()
    expect(ctx.toast.error).toHaveBeenCalledWith(
      '配置无效：仪表：上限必须大于下限',
    )
    ctx.wrapper.unmount()
  })
})

describe('保存后的缩略图和草稿', () => {
  function startThemeEdit() {
    const ctx = setup([node('a')])
    ctx.meta.setTheme('light')
    const { id, updatedAt } = payload()
    writeDraft(id, updatedAt, ctx.editor.nodes.value, ctx.meta.draft.value)
    return ctx
  }

  it('截图使用服务器确认的版本，清除已保存草稿', async () => {
    const ctx = startThemeEdit()
    const saved = {
      ...payload(),
      themeJson: { __base: 'light' },
      rowVersion: 8,
    }
    vi.mocked(ctx.file.saveMeta).mockImplementationOnce(() => {
      ctx.file.dashboard.value = saved
      return Promise.resolve(saved)
    })

    expect((await ctx.ops.save()).isSaved).toBe(true)
    expect(ctx.captureThumbnail).toHaveBeenCalledWith(saved)
    expect(readDraft(saved.id, saved.updatedAt)).toBeNull()
    ctx.wrapper.unmount()
  })

  it('保存失败保留草稿与已有缩略图', async () => {
    const ctx = startThemeEdit()
    const { id, updatedAt } = payload()

    expect((await ctx.ops.save()).isSaved).toBe(false)
    expect(ctx.captureThumbnail).not.toHaveBeenCalled()
    expect(readDraft(id, updatedAt)?.meta?.themeJson).toEqual({
      __base: 'light',
    })
    ctx.wrapper.unmount()
  })

  it('保存期间继续编辑时保留新草稿，并为服务器已保存的版本截图', async () => {
    const ctx = startThemeEdit()
    const saved = {
      ...payload(),
      themeJson: { __base: 'light' },
      rowVersion: 8,
    }
    vi.mocked(ctx.file.saveMeta).mockImplementationOnce(() => {
      ctx.meta.setTheme('emerald')
      writeDraft(
        saved.id,
        saved.updatedAt,
        ctx.editor.nodes.value,
        ctx.meta.draft.value,
      )
      ctx.file.dashboard.value = saved
      return Promise.resolve(saved)
    })

    expect((await ctx.ops.save()).isSaved).toBe(true)
    expect(ctx.captureThumbnail).toHaveBeenCalledWith(saved)
    expect(readDraft(saved.id, saved.updatedAt)?.meta?.themeJson).toEqual({
      __base: 'emerald',
    })
    ctx.wrapper.unmount()
  })

  it('保存期间换屏时不对新屏截图', async () => {
    const ctx = startThemeEdit()
    vi.mocked(ctx.file.saveMeta).mockImplementationOnce(() => {
      Object.defineProperty(ctx.file, 'resourceVersion', { value: 1 })
      ctx.file.dashboard.value = { ...payload(), id: 'other' }
      return Promise.resolve(payload())
    })

    expect((await ctx.ops.save()).isSaved).toBe(true)
    expect(ctx.captureThumbnail).not.toHaveBeenCalled()
    ctx.wrapper.unmount()
  })
})

describe('子编辑器入口', () => {
  // ⚠ 与属性面板落到同一个出口：各写一份的话「先保存再跳」这条前置只会在其中一条上
  it('按节点开时先把它选中，动作层与用户都看得见是哪一个', () => {
    const ctx = setup([node('a'), node('b')], {
      ...MANIFEST,
      subEditor: {
        configKey: 'parts',
        routeName: 'card-editor',
        label: '自定义卡片',
      },
    })

    ctx.ops.openSubEditor('b')

    expect(ctx.editor.selectedId.value).toBe('b')
  })

  // ⚠ 读声明不读模块类型：没有声明的节点这条入口本就不该出现，点了也不该有反应
  it('没有声明子编辑器的节点点了什么都不做', () => {
    const ctx = setup([node('a')])

    ctx.ops.openSubEditor('a')

    expect(ctx.editor.selectedId.value).toBeNull()
  })
})
