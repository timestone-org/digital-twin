/** @fileoverview 验证编辑器助手表面在添加、删除、改几何、排布与配置校验上的行为。 */
import { computed, defineComponent, h } from 'vue'
import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import type {
  AssistantToolCall,
  DashboardNodePayload,
  ModuleManifest,
} from '@dt/contracts'

import {
  useDashboardEditor,
  type DashboardEditor,
} from '@/composables/useDashboardEditor'
import type { AiSurface } from '@/features/ai/surfaces'
import { createEditorActions } from '@/pages/DashboardEditor/scripts/editorActions'
import { createArrangeActions } from '@/pages/DashboardEditor/scripts/editorArrange'
import { createEditorSurface } from '@/pages/DashboardEditor/scripts/aiSurface'

// 普通演示模块清单
const DEMO: ModuleManifest = {
  type: 'demo',
  displayName: '演示模块',
  category: '演示',
  defaultSize: { width: 100, height: 50 },
  configSchema: [{ key: 'title', label: '标题', type: 'string' }],
  bindings: [],
  component: () => Promise.resolve({ default: {} }),
}

// 演示容器模块清单
const BOX: ModuleManifest = {
  ...DEMO,
  type: 'box',
  displayName: '容器',
  isContainer: true,
}

// 不可配外壳的演示模块清单
const BARE: ModuleManifest = {
  ...DEMO,
  type: 'bare',
  displayName: '自绘壳',
  chromeConfigurable: false,
}

// 页脚钉位演示模块清单
const FOOT: ModuleManifest = {
  ...DEMO,
  type: 'foot',
  displayName: '页脚',
  isContainer: true,
  region: 'footer',
  defaultSize: { width: 1920, height: 72 },
}

const MANIFESTS = [DEMO, BOX, BARE, FOOT] // 可用演示模块清单集合

/**
 * 构造测试用大屏节点载荷。
 * @param id 节点标识
 * @param x 节点横坐标
 */
function node(id: string, x: number): DashboardNodePayload {
  return {
    id,
    dashboardId: 'd1',
    parentId: null,
    clientKey: null,
    moduleType: 'demo',
    x,
    y: 20,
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

/**
 * 构造助手工具调用请求。
 * @param name 工具名称
 * @param args 工具参数
 */
function call(name: string, args: Record<string, unknown>): AssistantToolCall {
  return { call_id: 'c1', name, arguments: args }
}

/** 编辑器助手测试环境上下文。 */
interface Harness {
  editor: DashboardEditor
  surface: AiSurface
}

/** 挂载编辑器实例并创建助手操作表面。 */
function setup(): Harness {
  let editor!: DashboardEditor
  let surface!: AiSurface
  /**
   * 按类型查找演示模块清单。
   * @param type 目标模块类型标识
   */
  const getManifest = (type: string): ModuleManifest | undefined =>
    MANIFESTS.find((one) => one.type === type)
  const host = defineComponent({
    /** 初始化编辑器与助手表面依赖。 */
    setup() {
      editor = useDashboardEditor(getManifest)
      editor.reset([node('a', 10), node('b', 200), node('c', 500)])
      surface = createEditorSurface({
        editor,
        actions: createEditorActions({
          editor,
          dashboardId: () => 'd1',
          getManifest,
          design: () => ({ width: 1920, height: 1080 }),
        }),
        arrange: createArrangeActions({
          editor,
          getManifest,
          design: () => ({ width: 1920, height: 1080 }),
          steps: () => ({ x: 8, y: 8 }),
          dashboardId: () => 'd1',
          chrome: {
            rules: computed(() => []),
            setInteractions: vi.fn(),
            setSnap: vi.fn(),
            setGrid: vi.fn(),
          },
          notify: vi.fn(),
        }),
        chrome: {
          card: computed(() => ({})),
          rules: computed(() => []),
          setCard: vi.fn(),
          setInteractions: vi.fn(),
        },
        stageEl: () => null,
        readSample: () => undefined,
        save: () => Promise.resolve({ isSaved: true, message: null }),
        savedVersion: () => 1,
        getManifest,
      })
      return () => h('div')
    },
  })
  mount(host)
  return { editor, surface }
}

/** 验证助手添加模块时的返回信息、定位、撤销与错误拦截。 */
describe('摆模块', () => {
  /** 验证添加模块后返回新节点标识。 */
  it('新节点的 id 要还给模型', async () => {
    const { editor, surface } = setup()
    const got = (await surface.run(
      call('dashboard.add_module', { module_type: 'demo', x: 40, y: 60 }),
    )) as Record<string, unknown>
    expect(typeof got.node_id).toBe('string')
    expect(editor.nodes.value).toHaveLength(4)
  })

  /** 验证添加模块落在指定坐标并成为当前选中项。 */
  it('落在模型给的坐标上，并顺手选中它', async () => {
    const { editor, surface } = setup()
    const got = (await surface.run(
      call('dashboard.add_module', { module_type: 'demo', x: 40, y: 60 }),
    )) as Record<string, unknown>
    const created = editor.nodes.value.find((one) => one.id === got.node_id)
    expect(created).toMatchObject({ x: 40, y: 60 })
    expect(editor.selectedId.value).toBe(got.node_id)
  })

  /** 验证添加模块可通过一步撤销移除。 */
  it('一次撤销就退回没加之前', async () => {
    const { editor, surface } = setup()
    await surface.run(call('dashboard.add_module', { module_type: 'demo' }))
    editor.undo()
    expect(editor.nodes.value).toHaveLength(3)
  })

  /** 验证未知模块类型会抛出包含清单提示的错误。 */
  it('不认识的模块类型要抛，并指回清单', async () => {
    const { surface } = setup()
    await expect(
      surface.run(call('dashboard.add_module', { module_type: 'nope' })),
    ).rejects.toThrow(/modules\.catalog/)
  })

  /** 验证将模块放入非容器节点时抛出错误。 */
  it('落进装不下子节点的东西里要抛', async () => {
    const { surface } = setup()
    await expect(
      surface.run(
        call('dashboard.add_module', {
          module_type: 'demo',
          parent_id: 'a',
        }),
      ),
    ).rejects.toThrow(/装不下/)
  })
})

/** 验证助手删除节点的统计返回值与子树清理。 */
describe('删节点', () => {
  /** 验证删除容器时连同子孙移除并准确返回删除数量。 */
  it('连子孙一起数清再删', async () => {
    const { editor, surface } = setup()
    const created = (await surface.run(
      call('dashboard.add_module', { module_type: 'box', x: 0, y: 0 }),
    )) as Record<string, unknown>
    await surface.run(
      call('dashboard.add_module', {
        module_type: 'demo',
        parent_id: String(created.node_id),
      }),
    )
    const got = (await surface.run(
      call('dashboard.remove_node', { node_id: String(created.node_id) }),
    )) as Record<string, unknown>
    expect(got.removed_count).toBe(2)
    expect(editor.nodes.value).toHaveLength(3)
  })
})

/** 验证助手修改节点几何时的局部更新、回执一致性与校验。 */
describe('改几何', () => {
  /** 验证局部修改几何时仅更新传入维度。 */
  it('只给的那几维变，其余保持原值', async () => {
    const { editor, surface } = setup()
    await surface.run(
      call('dashboard.set_geometry', { node_id: 'a', x: 300, w: 240 }),
    )
    const target = editor.nodes.value.find((one) => one.id === 'a')
    expect(target).toMatchObject({ x: 300, y: 20, w: 240, h: 50 })
  })

  /** 验证钉位模块几何修改返回实际落库后的几何信息。 */
  it('钉位模块的回执报的是落库后的几何，不是入参', async () => {
    const { editor, surface } = setup()
    const added = (await surface.run(
      call('dashboard.add_module', { module_type: 'foot' }),
    )) as Record<string, unknown>
    const nodeId = String(added.node_id)

    const got = (await surface.run(
      call('dashboard.set_geometry', {
        node_id: nodeId,
        x: 300,
        y: 90,
        h: 120,
      }),
    )) as Record<string, unknown>

    expect(got).toMatchObject({ x: 0, y: 960, w: 1920, h: 120 })
    expect(editor.nodes.value.find((one) => one.id === nodeId)).toMatchObject({
      x: 0,
      y: 960,
      w: 1920,
      h: 120,
    })
  })

  /** 验证传入小数几何值时抛出校验错误。 */
  it('带小数的几何当场抛', async () => {
    const { surface } = setup()
    await expect(
      surface.run(call('dashboard.set_geometry', { node_id: 'a', x: 12.5 })),
    ).rejects.toThrow(/整数/)
  })
})

/** 验证助手对齐与分布排布的执行及校验规则。 */
describe('对齐排布', () => {
  /** 验证顶对齐会将所选节点调整至同一纵坐标。 */
  it('顶对齐把选中的几个拉到同一条线上', async () => {
    const { editor, surface } = setup()
    await surface.run(call('dashboard.set_geometry', { node_id: 'b', y: 400 }))
    await surface.run(
      call('dashboard.arrange', { action: 'top', node_ids: ['a', 'b'] }),
    )
    const tops = editor.nodes.value
      .filter((one) => one.id === 'a' || one.id === 'b')
      .map((one) => one.y)
    expect(new Set(tops).size).toBe(1)
  })

  /** 验证少于三个节点时执行分布操作会抛出错误。 */
  it('分布不足三个要抛，而不是静默成功', async () => {
    const { surface } = setup()
    await expect(
      surface.run(
        call('dashboard.arrange', {
          action: 'distribute-x',
          node_ids: ['a', 'b'],
        }),
      ),
    ).rejects.toThrow(/三个/)
  })

  /** 验证传入不存在的节点标识时抛出错误。 */
  it('画布上没有的 id 一律抛', async () => {
    const { surface } = setup()
    await expect(
      surface.run(
        call('dashboard.arrange', { action: 'top', node_ids: ['a', 'zzz'] }),
      ),
    ).rejects.toThrow(/zzz/)
  })
})

/** 验证助手对无效配置键与受限外观键的拦截行为。 */
describe('拦下写得进去但不生效的配置键', () => {
  /** 验证写入清单未声明的配置字段时抛出错误。 */
  it('清单里没有的配置字段要抛', async () => {
    const { surface } = setup()
    await expect(
      surface.run(
        call('dashboard.set_config', {
          node_id: 'a',
          path: ['notAField'],
          value: 1,
        }),
      ),
    ).rejects.toThrow(/notAField/)
  })

  /** 验证不支持外观配置的模块拒绝写入统一外观键。 */
  it('自绘外壳的模块拒收统一外观键', async () => {
    const { surface } = setup()
    const created = (await surface.run(
      call('dashboard.add_module', { module_type: 'bare', x: 0, y: 0 }),
    )) as Record<string, unknown>
    await expect(
      surface.run(
        call('dashboard.set_config', {
          node_id: String(created.node_id),
          path: ['__cardStyle', 'borderStyle'],
          value: 'none',
        }),
      ),
    ).rejects.toThrow(/外观/)
  })
})
