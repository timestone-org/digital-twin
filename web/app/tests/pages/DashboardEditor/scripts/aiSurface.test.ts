/**
 * @fileoverview 验证大屏编辑器助手能力面的画布读取、绑定写入、配置更新与未知工具异常处理。
 */
import { computed } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { mount } from '@vue/test-utils'
import type {
  AssistantToolCall,
  DashboardNodePayload,
  ModuleManifest,
} from '@dt/contracts'

import {
  useDashboardEditor,
  type DashboardEditor,
} from '@/composables/useDashboardEditor'
import { createEditorActions } from '@/pages/DashboardEditor/scripts/editorActions'
import { createArrangeActions } from '@/pages/DashboardEditor/scripts/editorArrange'
import { createEditorSurface } from '@/pages/DashboardEditor/scripts/aiSurface'
import type { AiSurface } from '@/features/ai/surfaces'

// 演示模块清单样例
const MANIFEST: ModuleManifest = {
  type: 'demo',
  displayName: '演示模块',
  category: '演示',
  defaultSize: { width: 100, height: 50 },
  configSchema: [],
  bindings: [
    {
      key: 'itemValues',
      label: '读数',
      dataType: 'number',
      isArray: true,
      arrayFields: [{ key: 'value', label: '读数', dataType: 'number' }],
    },
  ],
  component: () => Promise.resolve({ default: {} }),
}

/**
 * 构造测试用大屏节点数据。
 * @param id 节点标识
 */
function node(id: string): DashboardNodePayload {
  return {
    id,
    dashboardId: 'd1',
    parentId: null,
    clientKey: null,
    moduleType: 'demo',
    x: 10,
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
 * 构造助手工具调用载荷。
 * @param name 工具名称
 * @param args 工具参数对象
 */
function call(name: string, args: Record<string, unknown>): AssistantToolCall {
  return { call_id: 'c1', name, arguments: args }
}

/** 助手能力面测试环境聚合对象。 */
interface Harness {
  editor: DashboardEditor
  surface: AiSurface
}

/** 挂载宿主组件并初始化编辑器与助手能力面。 */
function setup(): Harness {
  let editor!: DashboardEditor
  let surface!: AiSurface
  const host = defineComponent({
    /** 初始化宿主组件并创建编辑器助手能力面。 */
    setup() {
      editor = useDashboardEditor(() => MANIFEST)
      editor.reset([node('a'), node('b')])
      surface = createEditorSurface({
        editor,
        actions: createEditorActions({
          editor,
          dashboardId: () => 'd1',
          getManifest: () => MANIFEST,
          design: () => ({ width: 1920, height: 1080 }),
        }),
        arrange: createArrangeActions({
          editor,
          getManifest: () => MANIFEST,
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
        getManifest: () => MANIFEST,
      })
      return () => h('div')
    },
  })
  mount(host)
  return { editor, surface }
}

/** 验证画布摘要与分页节点读取工具。 */
describe('读画布', () => {
  /** 验证节点列表支持偏移续读与已选中过滤。 */
  it('可以续读摘要之外的画布节点，并限定已选中范围', async () => {
    const { editor, surface } = setup()
    editor.reset(
      Array.from({ length: 121 }, (_, index) =>
        node(`n${String(index).padStart(3, '0')}`),
      ),
    )
    editor.setSelection(['n120'])
    expect(
      await surface.run(call('dashboard.list_nodes', { offset: 120 })),
    ).toMatchObject({
      total: 121,
      returned: 1,
      has_more: false,
      nodes: [{ id: 'n120' }],
    })
    expect(
      await surface.run(call('dashboard.list_nodes', { selected_only: true })),
    ).toMatchObject({
      total: 1,
      nodes: [{ id: 'n120' }],
    })
  })
  /** 验证画布摘要返回节点数、选中状态与节点列表。 */
  it('给出节点数、选中项与每个节点的摘要', async () => {
    const { surface } = setup()
    const shot = await surface.run(call('dashboard.read_canvas', {}))
    expect(shot).toMatchObject({
      node_count: 2,
      selected_id: null,
      selected_ids: [],
      selected: [],
    })
  })

  /** 验证多选状态下返回完整选中集合。 */
  it('框选了几个就给几个，不是只给最后点的那一个', async () => {
    const { editor, surface } = setup()
    editor.setSelection(['a', 'b'])
    editor.flush()
    const shot = (await surface.run(
      call('dashboard.read_canvas', {}),
    )) as Record<string, unknown>
    expect(shot.selected_ids).toEqual(['a', 'b'])
    expect(
      (shot.selected as Record<string, unknown>[]).map((one) => one.id),
    ).toEqual(['a', 'b'])
  })

  /** 验证多选时保留单选字段指向主选中节点。 */
  it('单选那一格留着——老口径不许主动删', async () => {
    const { editor, surface } = setup()
    editor.setSelection(['a', 'b'])
    editor.flush()
    const shot = (await surface.run(
      call('dashboard.read_canvas', {}),
    )) as Record<string, unknown>
    expect(shot.selected_id).toBe('b')
  })

  /** 验证节点摘要包含模块类型与显示名称。 */
  it('摘要里带着模块类型与人读名字', async () => {
    const { surface } = setup()
    const shot = (await surface.run(
      call('dashboard.read_canvas', {}),
    )) as Record<string, unknown>
    const nodes = shot.nodes
    expect(Array.isArray(nodes)).toBe(true)
    expect((nodes as Record<string, unknown>[])[0]).toMatchObject({
      id: 'a',
      module_type: 'demo',
      label: '演示模块',
    })
  })
})

/** 验证绑定写入工具的选中提示、撤销支持与参数校验。 */
describe('写绑定', () => {
  /** 验证写入绑定前自动选中目标节点。 */
  it('动手之前先选中那个画布节点', async () => {
    const { editor, surface } = setup()
    await surface.run(
      call('dashboard.write_binding', {
        node_id: 'b',
        field_key: 'itemValues[0].value',
        node_key: 'src:K1_TT02_PI',
      }),
    )
    expect(editor.selectedId.value).toBe('b')
  })

  /** 验证点位绑定正确写入目标节点。 */
  it('点位真的写进了那条绑定', async () => {
    const { editor, surface } = setup()
    await surface.run(
      call('dashboard.write_binding', {
        node_id: 'b',
        field_key: 'itemValues[0].value',
        node_key: 'src:K1_TT02_PI',
      }),
    )
    const target = editor.nodes.value.find((one) => one.id === 'b')
    expect(target?.bindings[0]).toMatchObject({
      fieldKey: 'itemValues[0].value',
      nodeKey: 'src:K1_TT02_PI',
    })
  })

  /** 验证写入绑定可被一步撤销恢复。 */
  it('改动进了撤销栈，一次就能退回去', async () => {
    const { editor, surface } = setup()
    await surface.run(
      call('dashboard.write_binding', {
        node_id: 'b',
        field_key: 'itemValues[0].value',
        node_key: 'src:K1_TT02_PI',
      }),
    )
    expect(editor.canUndo.value).toBe(true)
    editor.undo()
    const target = editor.nodes.value.find((one) => one.id === 'b')
    expect(target?.bindings).toEqual([])
  })

  /** 验证缺少必填参数时抛出错误。 */
  it('少了参数就抛，而不是写出一条半截的绑定', async () => {
    const { surface } = setup()
    await expect(
      surface.run(call('dashboard.write_binding', { node_id: 'b' })),
    ).rejects.toThrow(/field_key/)
  })
})

/** 验证节点配置更新工具的路径写入与参数校验。 */
describe('改配置', () => {
  /** 验证按路径将值写入节点配置对象。 */
  it('按路径写进那个节点的配置', async () => {
    const { editor, surface } = setup()
    await surface.run(
      call('dashboard.set_config', {
        node_id: 'a',
        path: ['__cardStyle', 'borderStyle'],
        value: 'none',
      }),
    )
    const target = editor.nodes.value.find((one) => one.id === 'a')
    const style = target?.configJson.__cardStyle
    expect(style).toEqual({ borderStyle: 'none' })
  })

  /** 验证配置路径非数组时抛出异常。 */
  it('path 不是数组就抛', async () => {
    const { surface } = setup()
    await expect(
      surface.run(
        call('dashboard.set_config', {
          node_id: 'a',
          path: 'borderStyle',
          value: 'none',
        }),
      ),
    ).rejects.toThrow(/path/)
  })
})

/** 验证未注册工具调用的错误处理。 */
describe('认不出的工具', () => {
  /** 验证调用未知工具时抛出错误。 */
  it('一律抛，不静默成功', async () => {
    const { surface } = setup()
    await expect(surface.run(call('nothing.like_this', {}))).rejects.toThrow(
      /nothing\.like_this/,
    )
  })
})
