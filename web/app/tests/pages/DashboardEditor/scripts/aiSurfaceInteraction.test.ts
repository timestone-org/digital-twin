/**
 * @fileoverview 校验大屏编辑器 AI 助手在联动规则读写、合法性校验、弹窗提示与初始显隐上的行为契约。
 */
import { computed, defineComponent, h, ref, type Ref } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import type {
  AssistantToolCall,
  DashboardNodePayload,
  InteractionRule,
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

// 支持触发交互事件的测试控件清单。
const BUTTON: ModuleManifest = {
  type: 'button-demo',
  displayName: '分段按钮',
  category: '控件',
  defaultSize: { width: 100, height: 40 },
  configSchema: [],
  bindings: [],
  emitsInteractions: true,
  interactionEvents: ['click', 'select'],
  component: () => Promise.resolve({ default: {} }),
}

// 纯展示测试模块清单。
const PANEL: ModuleManifest = {
  type: 'panel-demo',
  displayName: '展示板',
  category: '数据',
  defaultSize: { width: 200, height: 100 },
  configSchema: [],
  bindings: [],
  component: () => Promise.resolve({ default: {} }),
}

// 测试用模块清单映射表。
const MANIFESTS: Record<string, ModuleManifest> = {
  [BUTTON.type]: BUTTON,
  [PANEL.type]: PANEL,
}

/**
 * 构造测试用画布节点载荷。
 *
 * @param id 节点标识
 * @param moduleType 模块类型标识
 * @param isVisible 节点初始可见状态
 */
function node(
  id: string,
  moduleType: string,
  isVisible = true,
): DashboardNodePayload {
  return {
    id,
    dashboardId: 'd1',
    parentId: null,
    clientKey: null,
    moduleType,
    x: 0,
    y: 0,
    w: 100,
    h: 50,
    zIndex: 0,
    isVisible,
    configJson: {},
    createdAt: '',
    updatedAt: '',
    bindings: [],
  }
}

/**
 * 构造助手工具调用请求。
 *
 * @param name 工具名称
 * @param args 工具参数对象
 */
function call(name: string, args: Record<string, unknown>): AssistantToolCall {
  return { call_id: 'c1', name, arguments: args }
}

/** 测试环境句柄集合。 */
interface Harness {
  editor: DashboardEditor
  surface: AiSurface
  rules: Ref<InteractionRule[]>
}

/** 挂载测试宿主并初始化编辑器、联动规则与助手表面。 */
function setup(): Harness {
  let editor!: DashboardEditor
  let surface!: AiSurface
  const rules = ref<InteractionRule[]>([])
  /**
   * 按模块类型查询测试清单。
   *
   * @param type 模块类型标识
   */
  const getManifest = (type: string): ModuleManifest | undefined =>
    MANIFESTS[type]
  const host = defineComponent({
    /** 初始化宿主组件并创建助手表面。 */
    setup() {
      editor = useDashboardEditor(getManifest)
      editor.reset([
        node('btn', BUTTON.type),
        node('panel', PANEL.type),
        node('modal', PANEL.type, false),
      ])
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
            rules: computed(() => rules.value),
            setInteractions: (next) => {
              rules.value = next
            },
            setSnap: vi.fn(),
            setGrid: vi.fn(),
          },
          notify: vi.fn(),
        }),
        chrome: {
          card: computed(() => ({})),
          rules: computed(() => rules.value),
          setCard: vi.fn(),
          setInteractions: (next) => {
            rules.value = next
          },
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
  return { editor, surface, rules }
}

/**
 * 通过助手表面执行指定工具调用并返回结果对象。
 *
 * @param surface 助手表面实例
 * @param name 工具名称
 * @param args 工具参数对象
 */
async function run(
  surface: AiSurface,
  name: string,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const got = await surface.run(call(name, args))
  return got as Record<string, unknown>
}

/** 构造点击按钮显示展示板的联动规则参数。 */
function showPanel(): Record<string, unknown> {
  return {
    source_node_id: 'btn',
    event: 'click',
    action: { type: 'show', targets: ['panel'] },
  }
}

/** 联动规则读取与诊断行为。 */
describe('读联动', () => {
  /** 验证仅有声明交互事件的模块出现在可选触发源中。 */
  it('只有会上抛事件的模块进 sources，纯展示模块不进', async () => {
    const { surface } = setup()
    const got = await run(surface, 'dashboard.read_interactions', {})
    const sources = got.sources as { node_id: string; events: string[] }[]
    expect(sources.map((one) => one.node_id)).toEqual(['btn'])
    expect(sources[0]?.events).toEqual(['click', 'select'])
  })

  /** 验证目标节点缺失时返回对应问题说明。 */
  it('目标节点被删过的存量规则，problems 当场报出来', async () => {
    const { surface, rules } = setup()
    rules.value = [
      {
        id: 'r1',
        source: { nodeId: 'btn', event: 'click' },
        action: { type: 'show', targets: ['gone'] },
      },
    ]
    const got = await run(surface, 'dashboard.read_interactions', {})
    const listed = got.rules as { problems: string[] }[]
    expect(listed[0]?.problems.join()).toContain('gone')
  })

  /** 验证源节点缺失时仅报告源节点失效问题。 */
  it('源节点自己被删的规则，problems 只报源那一条', async () => {
    const { surface, rules } = setup()
    rules.value = [
      {
        id: 'r1',
        source: { nodeId: 'gone', event: 'click' },
        action: { type: 'show', targets: ['panel'] },
      },
    ]
    const got = await run(surface, 'dashboard.read_interactions', {})
    const listed = got.rules as { problems: string[] }[]
    expect(listed[0]?.problems).toEqual(['源节点已被删，这条规则永远不触发'])
  })
})

/** 联动规则新增与更新行为。 */
describe('写一条联动', () => {
  /** 验证新建联动规则后会写入规则表并选中源节点。 */
  it('新建一条，落进规则表并选中源节点', async () => {
    const { surface, editor, rules } = setup()
    const got = await run(surface, 'dashboard.write_interaction', showPanel())
    expect(got.is_new).toBe(true)
    expect(rules.value).toHaveLength(1)
    expect(rules.value[0]?.id).toBe(got.rule_id)
    expect(editor.selectedId.value).toBe('btn')
  })

  /** 验证写入联动规则的回执说明不可撤销限制。 */
  it('回执里明说这一步撤不回来', async () => {
    const { surface } = setup()
    const got = await run(surface, 'dashboard.write_interaction', showPanel())
    expect(String(got.note)).toContain('Ctrl+Z')
  })

  /** 验证传入已有规则标识时原地更新对应规则。 */
  it('给 rule_id 是改那一条，不是再加一条', async () => {
    const { surface, rules } = setup()
    const first = await run(surface, 'dashboard.write_interaction', showPanel())
    await run(surface, 'dashboard.write_interaction', {
      ...showPanel(),
      rule_id: first.rule_id,
      action: { type: 'hide', targets: ['panel'] },
    })
    expect(rules.value).toHaveLength(1)
    expect(rules.value[0]?.action.type).toBe('hide')
  })

  /** 验证传入不存在的规则标识时抛出错误且不新增规则。 */
  it('认不出的 rule_id 当场抛，不静默新建', async () => {
    const { surface, rules } = setup()
    await expect(
      run(surface, 'dashboard.write_interaction', {
        ...showPanel(),
        rule_id: 'nope',
      }),
    ).rejects.toThrow('没有 nope')
    expect(rules.value).toHaveLength(0)
  })
})

/** 非法联动规则拒绝行为。 */
describe('写不进去的那几种', () => {
  /** 验证纯展示模块作为触发源时被拒绝。 */
  it('纯展示模块当触发源，拒收', async () => {
    const { surface } = setup()
    await expect(
      run(surface, 'dashboard.write_interaction', {
        ...showPanel(),
        source_node_id: 'panel',
      }),
    ).rejects.toThrow('不会上抛交互事件')
  })

  /** 验证使用源节点未声明的事件时被拒绝并提示可选事件。 */
  it('源发不出的事件，拒收并说出它发得出哪几个', async () => {
    const { surface } = setup()
    await expect(
      run(surface, 'dashboard.write_interaction', {
        ...showPanel(),
        event: 'change',
      }),
    ).rejects.toThrow('click、select')
  })

  /** 验证目标节点不存在于画布时被拒绝。 */
  it('目标节点不在画布上，拒收', async () => {
    const { surface } = setup()
    await expect(
      run(surface, 'dashboard.write_interaction', {
        ...showPanel(),
        action: { type: 'show', targets: ['panel', 'gone'] },
      }),
    ).rejects.toThrow('gone')
  })

  /** 验证显隐动作目标列表为空时被拒绝。 */
  it('显隐类一个目标都不给，拒收', async () => {
    const { surface } = setup()
    await expect(
      run(surface, 'dashboard.write_interaction', {
        ...showPanel(),
        action: { type: 'show', targets: [] },
      }),
    ).rejects.toThrow('不能为空')
  })

  /** 验证跳转目标误填画布节点标识时被拒绝。 */
  it('跳转目标填成画布节点 id，拒收——这一档最常见的错', async () => {
    const { surface } = setup()
    await expect(
      run(surface, 'dashboard.write_interaction', {
        ...showPanel(),
        action: { type: 'navigate', target: 'panel' },
      }),
    ).rejects.toThrow('不是大屏 id')
  })

  /** 验证按值跳转路由存在空匹配值时被拒绝。 */
  it('按值跳转的值留空，拒收——留空那条永远不命中', async () => {
    const { surface } = setup()
    await expect(
      run(surface, 'dashboard.write_interaction', {
        ...showPanel(),
        action: {
          type: 'navigateByValue',
          routes: [{ value: '', target: 'other-screen' }],
        },
      }),
    ).rejects.toThrow('不能留空')
  })

  /** 验证按值跳转路由存在重复匹配值时被拒绝。 */
  it('按值跳转的值重复，拒收——后面那条永远不生效', async () => {
    const { surface } = setup()
    await expect(
      run(surface, 'dashboard.write_interaction', {
        ...showPanel(),
        action: {
          type: 'navigateByValue',
          routes: [
            { value: 'a', target: 's1' },
            { value: 'a', target: 's2' },
          ],
        },
      }),
    ).rejects.toThrow('重复')
  })

  /** 验证动作对象结构不合法时被拒绝。 */
  it('action 的形状不对，拒收并说清每一档要什么', async () => {
    const { surface } = setup()
    await expect(
      run(surface, 'dashboard.write_interaction', {
        ...showPanel(),
        action: { type: 'show' },
      }),
    ).rejects.toThrow('形状不对')
  })
})

/** 互斥切换、跨屏跳转与关闭弹窗联动行为。 */
describe('互斥切换与跳转', () => {
  /** 验证可正常写入按值互斥切换规则。 */
  it('按值互斥切换写得进去', async () => {
    const { surface, rules } = setup()
    await run(surface, 'dashboard.write_interaction', {
      ...showPanel(),
      event: 'select',
      action: {
        type: 'setActive',
        groups: [
          { value: 'a', targets: ['panel'] },
          { value: 'b', targets: ['modal'] },
        ],
      },
    })
    expect(rules.value[0]?.action).toEqual({
      type: 'setActive',
      groups: [
        { value: 'a', targets: ['panel'] },
        { value: 'b', targets: ['modal'] },
      ],
    })
  })

  /** 验证互斥切换分组为空时被拒绝。 */
  it('一组都不给的互斥切换，拒收', async () => {
    const { surface } = setup()
    await expect(
      run(surface, 'dashboard.write_interaction', {
        ...showPanel(),
        action: { type: 'setActive', groups: [] },
      }),
    ).rejects.toThrow('一条都没有')
  })

  /** 验证互斥切换包含缺失目标节点时被拒绝。 */
  it('互斥切换里已被删的目标，拒收', async () => {
    const { surface } = setup()
    await expect(
      run(surface, 'dashboard.write_interaction', {
        ...showPanel(),
        action: {
          type: 'setActive',
          groups: [{ value: 'a', targets: ['gone'] }],
        },
      }),
    ).rejects.toThrow('gone')
  })

  /** 验证可正常写入跨屏跳转规则。 */
  it('跳到另一张大屏写得进去', async () => {
    const { surface, rules } = setup()
    await run(surface, 'dashboard.write_interaction', {
      ...showPanel(),
      action: { type: 'navigate', target: 'other-dashboard' },
    })
    expect(rules.value[0]?.action).toEqual({
      type: 'navigate',
      target: 'other-dashboard',
    })
  })

  /** 验证跨屏跳转目标不被误判为缺失画布节点。 */
  it('跳转目标是大屏不是节点，读回来时 problems 空', async () => {
    const { surface, rules } = setup()
    rules.value = [
      {
        id: 'r1',
        source: { nodeId: 'btn', event: 'click' },
        action: { type: 'navigate', target: 'other-dashboard' },
      },
    ]
    const got = await run(surface, 'dashboard.read_interactions', {})
    expect((got.rules as { problems: string[] }[])[0]?.problems).toEqual([])
  })

  /** 验证可正常写入无目标参数的关闭弹窗规则。 */
  it('关闭弹窗那一档不点名任何东西，照样写得进去', async () => {
    const { surface, rules } = setup()
    await run(surface, 'dashboard.write_interaction', {
      ...showPanel(),
      action: { type: 'closeModal' },
    })
    expect(rules.value[0]?.action).toEqual({ type: 'closeModal' })
  })
})

/** 打开弹窗动作警告行为。 */
describe('弹窗那一档', () => {
  /** 验证弹窗目标节点初始可见时返回警告提示。 */
  it('目标还在屏上时给一条 warnings：两处会各画一份', async () => {
    const { surface } = setup()
    const got = await run(surface, 'dashboard.write_interaction', {
      ...showPanel(),
      action: { type: 'openModal', target: 'panel' },
    })
    expect(String((got.warnings as string[])[0])).toContain('set_visible')
  })

  /** 验证弹窗目标节点已初始隐藏时不产生警告。 */
  it('目标已经是初始隐藏时不啰嗦', async () => {
    const { surface } = setup()
    const got = await run(surface, 'dashboard.write_interaction', {
      ...showPanel(),
      action: { type: 'openModal', target: 'modal' },
    })
    expect(got.warnings).toEqual([])
  })
})

/** 联动规则删除行为。 */
describe('删一条联动', () => {
  /** 验证删除规则后从规则表移除并完整返回被删内容。 */
  it('整条原样交还——这条轴上唯一的撤销依据', async () => {
    const { surface, rules } = setup()
    const first = await run(surface, 'dashboard.write_interaction', showPanel())
    const got = await run(surface, 'dashboard.remove_interaction', {
      rule_id: first.rule_id,
    })
    expect(rules.value).toHaveLength(0)
    expect(got.removed).toEqual({
      rule_id: first.rule_id,
      source_node_id: 'btn',
      event: 'click',
      action: { type: 'show', targets: ['panel'] },
    })
  })

  /** 验证删除不存在的规则标识时抛出错误。 */
  it('认不出的 rule_id 当场抛', async () => {
    const { surface } = setup()
    await expect(
      run(surface, 'dashboard.remove_interaction', { rule_id: 'nope' }),
    ).rejects.toThrow('没有 nope')
  })
})

/** 节点初始显隐设置行为。 */
describe('初始显隐', () => {
  /** 验证修改初始显隐状态后支持撤销恢复。 */
  it('改得动，而且落在撤销栈上', async () => {
    const { surface, editor } = setup()
    await run(surface, 'dashboard.set_visible', {
      node_id: 'panel',
      is_visible: false,
    })
    expect(
      editor.nodes.value.find((one) => one.id === 'panel')?.isVisible,
    ).toBe(false)
    editor.undo()
    expect(
      editor.nodes.value.find((one) => one.id === 'panel')?.isVisible,
    ).toBe(true)
  })

  /** 验证未传入布尔值时拒绝设置初始显隐。 */
  it('不给真假值当场抛，不当成 false', async () => {
    const { surface } = setup()
    await expect(
      run(surface, 'dashboard.set_visible', { node_id: 'panel' }),
    ).rejects.toThrow('必须是真假值')
  })
})
