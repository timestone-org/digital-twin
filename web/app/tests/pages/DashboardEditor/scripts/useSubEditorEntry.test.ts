/**
 * @fileoverview 验证子编辑器入口在未保存改动确认、保存成功前置与按节点打开流程中的行为。
 */
import type { ModuleManifest, ModuleSubEditor } from '@dt/contracts'
import { flushPromises, mount } from '@vue/test-utils'
import { computed, defineComponent, h, ref } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const push = vi.fn()
vi.mock('vue-router', () => ({ useRouter: () => ({ push }) }))

import type { DashboardEditor } from '@/composables/useDashboardEditor'
import { useOpenSubEditor } from '@/features/dashboard/editorContext'
import {
  openSubEditor,
  useSubEditorEntry,
} from '@/pages/DashboardEditor/scripts/useSubEditorEntry'

// 测试用子编辑器声明
const SUB_EDITOR: ModuleSubEditor = {
  configKey: 'twin',
  routeName: 'twin-editor',
  label: '打开孪生编辑器',
}

/** 子编辑器入口测试配置项。 */
interface Options {
  dirty?: boolean
  askAnswer?: boolean
  /** false = 保存失败，脏标记不清。 */
  saveClears?: boolean
  selectedId?: string | null
}

/**
 * 挂载提供子编辑器入口的父子组件对并返回测试探针。
 * @param options 入口初始状态与回调选项
 */
function mountPair(options: Options) {
  const dirty = ref(options.dirty ?? false)
  const ask = vi.fn().mockResolvedValue(options.askAnswer ?? true)
  const save = vi.fn().mockImplementation(() => {
    if (options.saveClears !== false) dirty.value = false
    return Promise.resolve()
  })
  const error = vi.fn()
  const opened = ref<(() => void) | null>(null)

  const Child = defineComponent({
    /** 获取父级提供的子编辑器入口并绑定触发回调。 */
    setup() {
      const opener = useOpenSubEditor()
      opened.value = () => opener?.(SUB_EDITOR)
      return () => null
    },
  })

  const Parent = defineComponent({
    /** 注册子编辑器入口并渲染子组件。 */
    setup() {
      useSubEditorEntry({
        dashboardId: () => 'dash-1',
        selectedId: computed(() =>
          options.selectedId === undefined ? 'node-1' : options.selectedId,
        ),
        isDirty: () => dirty.value,
        save,
        confirm: { ask },
        toast: { error },
      })
      return () => h(Child)
    },
  })

  mount(Parent)

  return {
    ask,
    save,
    error,
    open: async (): Promise<void> => {
      opened.value?.()
      await flushPromises()
    },
  }
}

beforeEach(() => {
  push.mockReset()
  push.mockResolvedValue(undefined)
})

/** 验证子编辑器跳转前的保存确认与异常提示。 */
describe('子编辑器入口', () => {
  /** 验证无未保存改动时直接携带参数跳转。 */
  it('不脏时直接跳，参数带上大屏与节点', async () => {
    const pair = mountPair({ dirty: false })

    await pair.open()

    expect(pair.ask).not.toHaveBeenCalled()
    expect(push).toHaveBeenCalledWith({
      name: 'twin-editor',
      params: { dashboardId: 'dash-1', nodeId: 'node-1' },
    })
  })

  /** 验证有未保存改动且用户取消时不保存也不跳转。 */
  it('脏着先问；用户不同意就不跳，也不存', async () => {
    const pair = mountPair({ dirty: true, askAnswer: false })

    await pair.open()

    expect(pair.save).not.toHaveBeenCalled()
    expect(push).not.toHaveBeenCalled()
  })

  /** 验证确认弹窗文案保持通用不限定具体子编辑器类型。 */
  it('先存的提示不点名某一种编辑器', async () => {
    const probe = mountPair({ dirty: true, askAnswer: false })

    await probe.open()

    expect(probe.ask).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.not.stringContaining('孪生') as unknown,
      }),
    )
  })

  /** 验证用户确认后先完成保存再执行跳转。 */
  it('脏着同意后先存再跳', async () => {
    const pair = mountPair({ dirty: true, askAnswer: true })

    await pair.open()

    expect(pair.save).toHaveBeenCalledOnce()
    expect(push).toHaveBeenCalledOnce()
  })

  /** 验证保存失败仍处于脏状态时中止跳转。 */
  it('存没成功（还脏着）就不跳', async () => {
    const pair = mountPair({ dirty: true, askAnswer: true, saveClears: false })

    await pair.open()

    expect(push).not.toHaveBeenCalled()
  })

  /** 验证未选中节点时不执行跳转。 */
  it('没选中节点时什么也不做', async () => {
    const pair = mountPair({ selectedId: null })

    await pair.open()

    expect(push).not.toHaveBeenCalled()
  })

  /** 验证目标路由不存在时输出错误提示。 */
  it('路由不存在时给出提示', async () => {
    push.mockRejectedValue(new Error('No match'))
    const pair = mountPair({ dirty: false })

    await pair.open()

    expect(pair.error).toHaveBeenCalledWith(
      expect.stringContaining('twin-editor'),
    )
  })
})

/** 验证按节点打开子编辑器的前置校验与选中行为。 */
describe('按节点开', () => {
  const NODE = { id: 'node-1', moduleType: 'demo' }

  /**
   * 构造测试用模块清单。
   * @param subEditor 可选的子编辑器声明
   */
  function manifest(subEditor?: ModuleSubEditor): ModuleManifest {
    return {
      type: 'demo',
      displayName: '演示',
      category: '演示',
      chrome: 'bare',
      defaultSize: { width: 100, height: 100 },
      configSchema: [],
      bindings: [],
      preview: { config: {} },
      component: () => Promise.resolve({ default: { template: '<i />' } }),
      ...(subEditor === undefined ? {} : { subEditor }),
    }
  }

  /**
   * 构造用于子编辑器入口测试的编辑器替身。
   * @param nodes 画布节点列表
   */
  function fakeEditor(nodes: readonly { id: string; moduleType: string }[]) {
    return {
      nodes: computed(() => nodes),
      select: vi.fn(),
      flush: vi.fn(),
    } as unknown as DashboardEditor & {
      select: ReturnType<typeof vi.fn>
      flush: ReturnType<typeof vi.fn>
    }
  }

  /** 验证打开节点子编辑器前先选中并刷新待落盘改动。 */
  it('先选中再进，且先把在飞的改动落下', () => {
    const editor = fakeEditor([NODE])
    const enter = vi.fn()

    openSubEditor(editor, () => manifest(SUB_EDITOR), enter, 'node-1')

    expect(editor.select).toHaveBeenCalledWith('node-1')
    expect(editor.flush).toHaveBeenCalled()
    expect(enter).toHaveBeenCalledWith(SUB_EDITOR)
  })

  /** 验证未声明子编辑器的节点不触发跳转与选中。 */
  it('没有声明子编辑器的模块什么都不做', () => {
    const editor = fakeEditor([NODE])
    const enter = vi.fn()

    openSubEditor(editor, () => manifest(), enter, 'node-1')

    expect(enter).not.toHaveBeenCalled()
    expect(editor.select).not.toHaveBeenCalled()
  })

  /** 验证目标节点不存在时不触发子编辑器入口。 */
  it('节点已经不在了也不做', () => {
    const editor = fakeEditor([])
    const enter = vi.fn()

    openSubEditor(editor, () => manifest(SUB_EDITOR), enter, 'gone')

    expect(enter).not.toHaveBeenCalled()
  })
})
