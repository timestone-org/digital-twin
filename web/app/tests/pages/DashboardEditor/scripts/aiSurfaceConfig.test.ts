/**
 * @fileoverview 校验大屏编辑器 AI 助手在配置读写、数组配置项、绑定操作与外观应用上的行为契约。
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

// 测试用多指标模块清单。
const MANIFEST: ModuleManifest = {
  type: 'metric-demo',
  displayName: '实时数值',
  category: '数据',
  defaultSize: { width: 100, height: 50 },
  configSchema: [
    { key: 'title', label: '标题', type: 'string', default: '' },
    {
      key: 'items',
      label: '指标',
      type: 'array',
      minItems: 1,
      default: [{ label: '指标 1', unit: '', precision: 1 }],
      itemSchema: [
        { key: 'label', label: '名称', type: 'string', default: '' },
        { key: 'unit', label: '单位', type: 'string', default: '' },
        { key: 'precision', label: '小数位', type: 'number', default: 1 },
      ],
    },
    { key: 'align', label: '对齐', type: 'enum', default: 'center' },
  ],
  contentKeys: ['title', 'items'],
  unsupportedChromeKeys: ['backdropBlur'],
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
 * 构造测试用画布节点载荷。
 *
 * @param id 节点标识
 */
function node(id: string): DashboardNodePayload {
  return {
    id,
    dashboardId: 'd1',
    parentId: null,
    clientKey: null,
    moduleType: 'metric-demo',
    x: 10,
    y: 20,
    w: 100,
    h: 50,
    zIndex: 0,
    isVisible: true,
    configJson: { items: [{ label: '出口温度', unit: '°C', precision: 2 }] },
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

/**
 * 挂载测试宿主并初始化编辑器、操作集与助手表面。
 *
 * @param manifest 测试使用的模块清单
 */
function setup(manifest: ModuleManifest = MANIFEST): {
  editor: DashboardEditor
  actions: ReturnType<typeof createEditorActions>
  surface: AiSurface
} {
  let editor!: DashboardEditor
  let actions!: ReturnType<typeof createEditorActions>
  let surface!: AiSurface
  const host = defineComponent({
    /** 初始化宿主组件并创建测试上下文。 */
    setup() {
      editor = useDashboardEditor(() => manifest)
      editor.reset([node('a')])
      actions = createEditorActions({
        editor,
        dashboardId: () => 'd1',
        getManifest: () => manifest,
        design: () => ({ width: 1920, height: 1080 }),
      })
      surface = createEditorSurface({
        editor,
        actions,
        arrange: createArrangeActions({
          editor,
          getManifest: () => manifest,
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
        getManifest: () => manifest,
      })
      return () => h('div')
    },
  })
  mount(host)
  return { editor, actions, surface }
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

/**
 * 读取测试节点的指标配置列表。
 *
 * @param editor 编辑器实例
 */
function itemsOf(editor: DashboardEditor): Record<string, unknown>[] {
  const target = editor.nodes.value.find((one) => one.id === 'a')
  const rows: unknown = target?.configJson.items
  return Array.isArray(rows) ? (rows as Record<string, unknown>[]) : []
}

/** 节点配置读取行为。 */
describe('读配置', () => {
  /** 验证读取结果返回当前节点配置与模块类型。 */
  it('给出这个画布节点此刻配成什么样', async () => {
    const { surface } = setup()
    const shot = await run(surface, 'dashboard.read_config', { node_id: 'a' })

    expect(shot.config).toEqual({
      items: [{ label: '出口温度', unit: '°C', precision: 2 }],
    })
    expect(shot.module_type).toBe('metric-demo')
  })

  /** 验证读取结果单独返回卡片外观与不支持的外观键列表。 */
  it('外观单独一格，并说清这个模块画不出哪几个键', async () => {
    const { surface } = setup()
    const shot = await run(surface, 'dashboard.read_config', { node_id: 'a' })

    expect(shot.card_style).toEqual({})
    expect(shot.unsupported_chrome_keys).toEqual(['backdropBlur'])
  })
})

/** 数组配置项增删行为。 */
describe('数组配置项', () => {
  /** 验证新增数组项按子字段默认值填充并合并传入值。 */
  it('新项按 itemSchema 填默认，再盖上给的那几格', async () => {
    const { editor, surface } = setup()
    const shot = await run(surface, 'dashboard.add_config_item', {
      node_id: 'a',
      field: 'items',
      values: { label: '额定功率', unit: 'MW' },
    })

    expect(shot.index).toBe(1)
    expect(itemsOf(editor)[1]).toEqual({
      label: '额定功率',
      unit: 'MW',
      precision: 1,
    })
  })

  /** 验证新增数组项保持已有项内容不变。 */
  it('不动已有的那几项', async () => {
    const { editor, surface } = setup()
    await run(surface, 'dashboard.add_config_item', {
      node_id: 'a',
      field: 'items',
      values: { label: '额定功率' },
    })

    expect(itemsOf(editor)[0]).toEqual({
      label: '出口温度',
      unit: '°C',
      precision: 2,
    })
  })

  /** 验证单次新增数组项可通过一次撤销完全回退。 */
  it('加一项就是一笔，一次 Ctrl+Z 整个退回', async () => {
    const { editor, surface } = setup()
    await run(surface, 'dashboard.add_config_item', {
      node_id: 'a',
      field: 'items',
      values: { label: '额定功率' },
    })
    editor.undo()

    expect(itemsOf(editor)).toHaveLength(1)
  })

  /** 验证向非数组字段追加配置项时抛出错误。 */
  it('不是数组的字段当场抛，不硬写', async () => {
    const { surface } = setup()
    await expect(
      surface.run(
        call('dashboard.add_config_item', { node_id: 'a', field: 'title' }),
      ),
    ).rejects.toThrow(/不是数组/)
  })

  /** 验证向清单未声明的字段追加配置项时抛出错误。 */
  it('清单里没有的字段当场抛', async () => {
    const { surface } = setup()
    await expect(
      surface.run(
        call('dashboard.add_config_item', { node_id: 'a', field: 'zzz' }),
      ),
    ).rejects.toThrow(/zzz/)
  })

  /** 验证删除数组项导致数量低于最小限制时拒绝操作。 */
  it('删到低于 minItems 时拒绝', async () => {
    const { surface } = setup()
    await expect(
      surface.run(
        call('dashboard.remove_config_item', {
          node_id: 'a',
          field: 'items',
          index: 0,
        }),
      ),
    ).rejects.toThrow(/至少/)
  })

  /** 验证删除数组项后返回值提示后续绑定索引变化。 */
  it('删完要说清后面每一行的绑定都挪了位', async () => {
    const { surface } = setup()
    await run(surface, 'dashboard.add_config_item', {
      node_id: 'a',
      field: 'items',
      values: { label: '额定功率' },
    })
    const shot = await run(surface, 'dashboard.remove_config_item', {
      node_id: 'a',
      field: 'items',
      index: 0,
    })

    expect(String(shot.note)).toContain('绑定')
  })
})

/** 外观键词汇表查询行为。 */
describe('外观键词汇表', () => {
  /** 验证返回的外观键包含类型及合法枚举取值。 */
  it('给出键、类型与枚举的合法取值', async () => {
    const { surface } = setup()
    const shot = await run(surface, 'dashboard.chrome_keys', {})
    const keys = shot.keys as { key: string; values?: readonly string[] }[]
    const border = keys.find((one) => one.key === 'borderStyle')

    expect(border?.values).toContain('none')
  })
})

/** 常量与点位绑定写入行为。 */
describe('绑常量', () => {
  /** 验证写入静态常量后绑定来源为 static 且值正确。 */
  it('写得进去，且来源是 static', async () => {
    const { editor, surface } = setup()
    await run(surface, 'dashboard.write_binding', {
      node_id: 'a',
      field_key: 'itemValues[0].value',
      source_kind: 'static',
      value: 380,
    })
    const target = editor.nodes.value.find((one) => one.id === 'a')

    expect(target?.bindings[0]).toMatchObject({
      fieldKey: 'itemValues[0].value',
      sourceKind: 'static',
      staticValueJson: 380,
    })
  })

  /** 验证数值 0 可作为合法静态常量写入。 */
  it('0 与 false 都是合法常量', async () => {
    const { editor, surface } = setup()
    await run(surface, 'dashboard.write_binding', {
      node_id: 'a',
      field_key: 'itemValues[0].value',
      source_kind: 'static',
      value: 0,
    })
    const target = editor.nodes.value.find((one) => one.id === 'a')

    expect(target?.bindings[0]?.staticValueJson).toBe(0)
  })

  /** 验证静态常量值为 null 时拒绝写入。 */
  it('null 当场拒——那一层把它读成「没配过」', async () => {
    const { surface } = setup()
    await expect(
      surface.run(
        call('dashboard.write_binding', {
          node_id: 'a',
          field_key: 'itemValues[0].value',
          source_kind: 'static',
          value: null,
        }),
      ),
    ).rejects.toThrow(/null/)
  })

  /** 验证绑定来源切换为点位时保留原绑定标识。 */
  it('换成点位时沿用同一条绑定的 id', async () => {
    const { editor, surface } = setup()
    await run(surface, 'dashboard.write_binding', {
      node_id: 'a',
      field_key: 'itemValues[0].value',
      source_kind: 'static',
      value: 380,
    })
    const before = editor.nodes.value.find((one) => one.id === 'a')
    const firstId = before?.bindings[0]?.id
    await run(surface, 'dashboard.write_binding', {
      node_id: 'a',
      field_key: 'itemValues[0].value',
      source_kind: 'opcua',
      node_key: 'src:K1_TT02',
    })
    const after = editor.nodes.value.find((one) => one.id === 'a')

    expect(after?.bindings[0]?.id).toBe(firstId)
    expect(after?.bindings[0]).toMatchObject({
      sourceKind: 'opcua',
      nodeKey: 'src:K1_TT02',
    })
  })

  /** 验证传入未知绑定来源时抛出错误。 */
  it('认不出的来源直说，不默默当成点位', async () => {
    const { surface } = setup()
    await expect(
      surface.run(
        call('dashboard.write_binding', {
          node_id: 'a',
          field_key: 'itemValues[0].value',
          source_kind: 'unknown-source',
        }),
      ),
    ).rejects.toThrow(/unknown-source/)
  })
})

/** 绑定移除行为。 */
describe('解绑', () => {
  /** 验证移除绑定后对应槽位不再保留绑定记录。 */
  it('解掉之后那个槽上没有绑定了', async () => {
    const { editor, surface } = setup()
    await run(surface, 'dashboard.write_binding', {
      node_id: 'a',
      field_key: 'itemValues[0].value',
      source_kind: 'static',
      value: 380,
    })
    await run(surface, 'dashboard.remove_binding', {
      node_id: 'a',
      field_key: 'itemValues[0].value',
    })
    const target = editor.nodes.value.find((one) => one.id === 'a')

    expect(target?.bindings).toEqual([])
  })

  /** 验证移除不存在的绑定时抛出错误。 */
  it('本来就没有那条绑定时当场抛', async () => {
    const { surface } = setup()
    await expect(
      surface.run(
        call('dashboard.remove_binding', {
          node_id: 'a',
          field_key: 'itemValues[9].value',
        }),
      ),
    ).rejects.toThrow(/没有/)
  })
})

/** 画布选中项快照行为。 */
describe('选中项', () => {
  /** 验证画布快照单独列出当前选中的节点摘要。 */
  it('快照把用户选中的那些单拎出来', async () => {
    const { editor, surface } = setup()
    editor.select('a')
    editor.flush()
    const shot = await run(surface, 'dashboard.read_canvas', {})

    expect(shot.selected).toMatchObject([
      { id: 'a', module_type: 'metric-demo' },
    ])
  })

  /** 验证无选中节点时快照返回空数组。 */
  it('没选中时给空数组，不是一格 null', async () => {
    const { surface } = setup()
    const shot = await run(surface, 'dashboard.read_canvas', {})

    expect(shot.selected).toEqual([])
    expect(shot.selected_ids).toEqual([])
  })
})

/** 整体外观样式应用行为。 */
describe('套一整套观感', () => {
  /** 验证应用样式时替换外壳属性、覆盖指定配置并保留内容键。 */
  it('外壳整袋换掉，内芯逐键覆盖，一次一步撤销', async () => {
    const { editor, surface } = setup()
    await run(surface, 'dashboard.set_config', {
      node_id: 'a',
      path: ['__cardStyle', 'titleRule'],
      value: 'hatch',
    })

    const got = await run(surface, 'dashboard.apply_style', {
      node_id: 'a',
      chrome: { radius: 4 },
      config: { align: 'left' },
    })
    const config = editor.nodes.value[0]?.configJson ?? {}

    expect(got.ok).toBe(true)
    expect(config.__cardStyle).toEqual({ radius: 4 })
    expect(config.align).toBe('left')
    expect(config.items).toHaveLength(1)
  })

  /** 验证传入空外壳样式对象时移除卡片样式键。 */
  it('空外壳袋按删键处理，回落平台默认', async () => {
    const { editor, surface } = setup()
    await run(surface, 'dashboard.set_config', {
      node_id: 'a',
      path: ['__cardStyle', 'radius'],
      value: 8,
    })

    await run(surface, 'dashboard.apply_style', { node_id: 'a', chrome: {} })

    expect(editor.nodes.value[0]?.configJson).not.toHaveProperty('__cardStyle')
  })

  /** 验证样式包含当前模块不支持的配置键时拒绝应用。 */
  it('内芯里有这个模块没有的观感键就当场拒绝', async () => {
    const { surface } = setup()

    await expect(
      run(surface, 'dashboard.apply_style', {
        node_id: 'a',
        chrome: {},
        config: { cellShell: 'accent' },
      }),
    ).rejects.toThrow(/cellShell/)
  })

  /** 验证样式配置包含内容键时拒绝应用。 */
  it('内容键混进内芯里同样拒绝：它会把用户配好的指标抹掉', async () => {
    const { surface } = setup()

    await expect(
      run(surface, 'dashboard.apply_style', {
        node_id: 'a',
        chrome: {},
        config: { items: [] },
      }),
    ).rejects.toThrow(/items/)
  })

  /** 验证包含未知外观键时拒绝应用并提示外观词汇表。 */
  it('词汇表外的外壳键当场拒绝，并指路 chrome_keys', async () => {
    const { surface } = setup()

    await expect(
      run(surface, 'dashboard.apply_style', {
        node_id: 'a',
        chrome: { 出土文物: 1 },
      }),
    ).rejects.toThrow(/chrome_keys/)
  })

  /** 验证仅应用外壳样式时不修改模块内部配置键。 */
  it('只套外壳时内芯一个键都不动', async () => {
    const { editor, surface } = setup()

    await run(surface, 'dashboard.apply_style', {
      node_id: 'a',
      chrome: { radius: 4 },
    })
    const config = editor.nodes.value[0]?.configJson ?? {}

    expect(config.items).toHaveLength(1)
    expect(config.align).toBeUndefined()
  })
})

/** 未持久化数组默认值与子字段校验行为。 */
describe('未落库的数组默认项', () => {
  /** 验证空配置下追加数组项保留默认值并可撤销回空对象。 */
  it('追加保留默认项，撤销恢复未配置状态', async () => {
    const { editor, surface } = setup()
    editor.reset([{ ...node('a'), configJson: {} }])
    const result = await run(surface, 'dashboard.add_config_item', {
      node_id: 'a',
      field: 'items',
      values: { label: '新增' },
    })
    expect(result.index).toBe(1)
    expect(itemsOf(editor).map((row) => row.label)).toEqual(['指标 1', '新增'])
    editor.undo()
    expect(editor.nodes.value[0]?.configJson).toEqual({})
  })

  /** 验证新增数组项提示不预设具体子槽名。 */
  it('新增项不猜子槽名', async () => {
    const { surface } = setup()
    const result = await run(surface, 'dashboard.add_config_item', {
      node_id: 'a',
      field: 'items',
      values: { label: '新增' },
    })
    expect(String(result.note)).not.toContain('.value')
    expect(String(result.note)).toContain('read_bindings')
  })

  /** 验证非法的数组子字段路径、类型或越界下标被拒绝且不改动状态。 */
  it.each([
    { path: ['items', 0, 'typo'], value: 1 },
    { path: ['items', 0, 'precision'], value: '2' },
    { path: ['items', 9, 'label'], value: '越界' },
  ])('拒绝错误的子字段配置 $path', async (args) => {
    const { editor, surface } = setup()
    const before = JSON.stringify(editor.nodes.value)
    await expect(
      surface.run(
        call('dashboard.set_config', {
          node_id: 'a',
          ...args,
        }),
      ),
    ).rejects.toThrow()
    expect(JSON.stringify(editor.nodes.value)).toBe(before)
  })
})

/** 样式、配置路径校验与绑定撤销隔离行为。 */
describe('P3 校验与撤销隔离回归（BUG-318/323/325）', () => {
  /** 验证应用样式时拒绝自绘外壳模块与不支持的外观键。 */
  it('apply_style 拒绝自绘外壳模块与不支持的外观键', async () => {
    const bare = setup({ ...MANIFEST, chromeConfigurable: false })
    await expect(
      run(bare.surface, 'dashboard.apply_style', {
        node_id: 'a',
        chrome: { radius: 4 },
      }),
    ).rejects.toThrow(/自绘外壳/)

    const normal = setup()
    await expect(
      run(normal.surface, 'dashboard.apply_style', {
        node_id: 'a',
        chrome: { backdropBlur: 8 },
      }),
    ).rejects.toThrow(/backdropBlur/)
  })

  /** 验证配置写入拒绝非法根路径、未声明内部键与非法卡片样式载荷。 */
  it('set_config 拒绝数字根路径、未声明 __* 键与非法 __cardStyle 载荷', async () => {
    const { surface } = setup()
    await expect(
      run(surface, 'dashboard.set_config', {
        node_id: 'a',
        path: [0],
        value: 'bad',
      }),
    ).rejects.toThrow(/根路径/)
    await expect(
      run(surface, 'dashboard.set_config', {
        node_id: 'a',
        path: ['__secret'],
        value: 1,
      }),
    ).rejects.toThrow(/__secret/)
    await expect(
      run(surface, 'dashboard.set_config', {
        node_id: 'a',
        path: ['__cardStyle'],
        value: 'not-object',
      }),
    ).rejects.toThrow(/对象或 null/)
    await expect(
      run(surface, 'dashboard.set_config', {
        node_id: 'a',
        path: ['__cardStyle'],
        value: { unknownChrome: 1 },
      }),
    ).rejects.toThrow(/chrome_keys/)
    await expect(
      run(surface, 'dashboard.set_config', {
        node_id: 'a',
        path: ['__cardStyle'],
        value: { backdropBlur: 6 },
      }),
    ).rejects.toThrow(/backdropBlur/)
    await expect(
      run(surface, 'dashboard.set_config', {
        node_id: 'a',
        path: ['__cardStyle', 'unknownChrome'],
        value: 1,
      }),
    ).rejects.toThrow(/chrome_keys/)
    await run(surface, 'dashboard.set_config', {
      node_id: 'a',
      path: ['__cardStyle'],
      value: { radius: 6 },
    })
    await run(surface, 'dashboard.set_config', {
      node_id: 'a',
      path: ['__cardStyle'],
      value: null,
    })
  })

  /** 验证助手写入绑定后与后续同槽手动修改分别形成独立撤销步骤。 */
  it('write_binding 写入后立即闭合合并窗口，后续同槽手动编辑独立成撤销帧', async () => {
    const { editor, actions, surface } = setup()
    await run(surface, 'dashboard.write_binding', {
      node_id: 'a',
      field_key: 'itemValues[0].value',
      source_kind: 'static',
      value: 10,
    })
    const aiBinding = editor.nodes.value[0]?.bindings[0]
    expect(aiBinding).toBeDefined()
    if (aiBinding === undefined) throw new Error('expected binding')
    actions.writeBinding({ ...aiBinding, staticValueJson: 20 })

    expect(editor.nodes.value[0]?.bindings[0]?.staticValueJson).toBe(20)
    editor.undo()
    expect(editor.nodes.value[0]?.bindings[0]?.staticValueJson).toBe(10)
    editor.undo()
    expect(editor.nodes.value[0]?.bindings).toEqual([])
  })
})
