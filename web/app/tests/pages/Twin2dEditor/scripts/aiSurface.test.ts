/** @fileoverview 2D 孪生编辑器助手工作面工具契约测试。 */
import type {
  AssistantToolCall,
  BindingPayload,
  PointSample,
} from '@dt/contracts'
import {
  normalizeTwin2dConfig,
  twin2dRowsOfEntity,
  type Twin2dBindingRow,
  type Twin2dConfig,
} from '@dt/twin2d'
import { describe, expect, it, vi } from 'vitest'

import { createBinding } from '@/features/dashboard/editorDoc'
import { createTwin2dSurface } from '@/pages/Twin2dEditor/scripts/aiSurface'
import type { Twin2dSurfaceDeps } from '@/pages/Twin2dEditor/scripts/aiSurface'
import { createTwin2dSelection } from '@/pages/Twin2dEditor/scripts/editorSelection'
import type { Twin2dEditorSelection } from '@/pages/Twin2dEditor/scripts/editorSelection'

// 含两个同款水箱与一条连线的基准画布配置
const CONFIG: Twin2dConfig = normalizeTwin2dConfig({
  canvas: { width: 800, height: 600, grid: 20 },
  nodes: [
    { id: 'n1', styleId: 'water-tank', x: 10, y: 10, label: '1号水箱' },
    { id: 'n2', styleId: 'water-tank', x: 300, y: 10, label: '2号水箱' },
  ],
  edges: [{ id: 'e1', from: { nodeId: 'n1' }, to: { nodeId: 'n2' } }],
})

/**
 * 查找指定实体在指定槽位下的第一条绑定行。
 * @param entityId 实体 ID
 * @param slotKey 槽位键
 */
function rowOf(entityId: string, slotKey: string): Twin2dBindingRow {
  const found = twin2dRowsOfEntity(CONFIG, entityId).find(
    (row) => row.slotKey === slotKey,
  )
  if (found === undefined) {
    throw new Error(`${entityId} 在 ${slotKey} 上没有行，这份夹具立不住`)
  }
  return found
}

const SOURCE = rowOf('n1', 'nodeValues') // 源节点的首条读数绑定行
// 目标节点上与源行槽位匹配的绑定行
const TARGET = twin2dRowsOfEntity(CONFIG, 'n2').find(
  (row) => row.entitySlot === SOURCE.entitySlot,
)

/**
 * 构造助手工具调用请求对象。
 * @param name 工具名称
 * @param args 调用参数
 */
function call(name: string, args: Record<string, unknown>): AssistantToolCall {
  return { call_id: 'c1', name, arguments: args }
}

/**
 * 构造 OPC UA 点位绑定载荷。
 * @param fieldKey 绑定字段键
 * @param nodeKey 数据源点位键
 */
function point(fieldKey: string, nodeKey: string): BindingPayload {
  return { ...createBinding('n1', fieldKey), sourceKind: 'opcua', nodeKey }
}

/** 测试夹具可选初始化参数。 */
interface SetupOptions {
  bindings?: BindingPayload[]
  /** 画布上选中的实体 ID 列表。 */
  picked?: readonly string[]
  isSaved?: boolean
  message?: string | null
  samples?: Readonly<Record<string, PointSample>>
  /** 初始画布配置；传 null 表示未加载完成。 */
  config?: Twin2dConfig | null
}

/**
 * 创建助手工作面测试夹具与操作桩。
 * @param options 夹具初始化选项
 */
function setup(options: SetupOptions = {}) {
  const bindings = [...(options.bindings ?? [])]
  const write = vi.fn<(binding: BindingPayload) => void>()
  const writeMany = vi.fn<(list: readonly BindingPayload[]) => void>()
  const drop = vi.fn<(fieldKey: string) => void>()
  const save = vi.fn(() =>
    Promise.resolve({
      isSaved: options.isSaved ?? true,
      message: options.message ?? null,
    }),
  )
  const selection: Twin2dEditorSelection = createTwin2dSelection()
  if (options.picked !== undefined) {
    selection.selectMany('nodes', options.picked, false)
  }
  const deps: Twin2dSurfaceDeps = {
    config: () => ('config' in options ? options.config : CONFIG) ?? null,
    patchConfig: () => undefined,
    bindings: () => bindings,
    write,
    writeMany,
    drop,
    nodeId: () => 'host',
    nodeLabel: () => '余热系统',
    moduleType: () => 'twin-2d-view',
    selection,
    read: (nodeKey) => options.samples?.[nodeKey],
    save,
    savedVersion: () => 12,
  }
  return {
    surface: createTwin2dSurface(deps),
    write,
    writeMany,
    drop,
    save,
    selection,
  }
}

/**
 * 执行指定工具并返回结果记录。
 * @param surface 工作面实例
 * @param name 工具名称
 * @param args 工具参数
 */
async function run(
  surface: ReturnType<typeof setup>['surface'],
  name: string,
  args: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  return (await surface.run(call(name, args))) as Record<string, unknown>
}

/** 验证编辑器工作面暴露的工具清单与身份。 */
describe('这一页摆出来的工具', () => {
  /** 验证工具清单不包含截图工具。 */
  it('不给截图', () => {
    const { surface } = setup()

    expect(surface.tools).not.toContain('dashboard.capture')
  })

  /** 验证工作面类型为 twin2d-editor。 */
  it('工作面认的是 twin2d-editor 这一档', () => {
    const { surface } = setup()

    expect(surface.kind).toBe('twin2d-editor')
  })

  /** 验证调用截图工具会明确抛出未实现错误。 */
  it('调截图一律抛，不静默成功', async () => {
    const { surface } = setup()

    await expect(surface.run(call('dashboard.capture', {}))).rejects.toThrow(
      /没有实现/,
    )
  })
})

/** 验证读取画布摘要与选中状态的行为。 */
describe('读画布', () => {
  /** 验证返回画布尺寸及节点、连线数量。 */
  it('给出画布尺寸与各类实体的条数', async () => {
    const { surface } = setup()

    const shot = await run(surface, 'dashboard.read_canvas')

    expect(shot).toMatchObject({
      is_ready: true,
      node_id: 'host',
      node_label: '余热系统',
      node_count: 2,
      edge_count: 1,
      canvas: { width: 800, height: 600, grid: 20 },
    })
  })

  /** 验证配置未就绪时如实返回 is_ready 为 false。 */
  it('配置还没读出来时如实说', async () => {
    const { surface } = setup({ config: null })

    const shot = await run(surface, 'dashboard.read_canvas')

    expect(shot.is_ready).toBe(false)
  })

  /** 验证多选时返回全部选中实体及对应名称。 */
  it('选了几个就给几个，名字是大纲上那一行的主名', async () => {
    const { surface } = setup({ picked: ['n1', 'n2'] })

    const shot = await run(surface, 'dashboard.read_canvas')

    expect(shot.selected_ids).toEqual(['n1', 'n2'])
    expect(shot.selected).toEqual([
      { kind: 'node', id: 'n1', name: '1号水箱' },
      { kind: 'node', id: 'n2', name: '2号水箱' },
    ])
    expect(shot.selected_id).toBe('n2')
  })

  /** 验证无选中时返回空列表与空单选值。 */
  it('一个都没选时是空表，不是编一个出来', async () => {
    const { surface } = setup()

    const shot = await run(surface, 'dashboard.read_canvas')

    expect(shot.selected_ids).toEqual([])
    expect(shot.selected).toEqual([])
    expect(shot.selected_id).toBeNull()
  })

  /** 验证样式编辑焦点不会被视为画布选中。 */
  it('正在编样式不算画布选中', async () => {
    const { surface, selection } = setup()
    selection.focusStyle('styles', 'water-tank')

    const shot = await run(surface, 'dashboard.read_canvas')

    expect(shot.selected).toEqual([])
  })
})

/** 验证读取绑定清单与筛选语义的行为。 */
describe('读绑定', () => {
  /** 验证按实体与槽位筛选仅返回目标读数槽。 */
  it('按2D实体及槽位筛选，只返回目标的真实读数槽', async () => {
    const { surface, write, save } = setup()
    const shot = await run(surface, 'dashboard.read_bindings', {
      node_id: 'host',
      entity_id: 'n2',
      slot_key: 'nodeValues',
      limit: 1,
    })
    expect(shot).toMatchObject({
      returned: 1,
      slots: [
        {
          key: 'nodeValues',
          rows: [
            {
              field_key: TARGET?.fieldKey,
              entity_id: 'n2',
              node_key: null,
            },
          ],
        },
      ],
    })
    expect(write).not.toHaveBeenCalled()
    expect(save).not.toHaveBeenCalled()
  })

  /** 验证每条绑定行包含所属实体名称与 ID。 */
  it('每一行都带着它喂的那个实体的名字', async () => {
    const { surface } = setup()

    const shot = await run(surface, 'dashboard.read_bindings')

    const slots = shot.slots as Record<string, unknown>[]
    const rows = slots.find((one) => one.key === 'nodeValues')?.rows as Record<
      string,
      unknown
    >[]
    expect(rows[0]).toMatchObject({
      field_key: SOURCE.fieldKey,
      entity: SOURCE.label,
      entity_id: 'n1',
      node_key: null,
    })
    expect(String(SOURCE.label)).toContain('1号水箱')
  })

  /** 验证返回的槽位标题使用清单展示名。 */
  it('槽名是清单上那一个，不是槽键', async () => {
    const { surface } = setup()

    const shot = await run(surface, 'dashboard.read_bindings')

    const slots = shot.slots as Record<string, unknown>[]
    expect(slots.find((one) => one.key === 'nodeStatus')?.label).toBe(
      '节点状态',
    )
  })
})

/** 验证写入绑定与入参校验行为。 */
describe('写绑定', () => {
  /** 验证合法写入会落到页面回调并回报实体名称。 */
  it('落到页面那一支上，并回报绑的是哪一行', async () => {
    const { surface, write } = setup()

    const got = await run(surface, 'dashboard.write_binding', {
      field_key: SOURCE.fieldKey,
      node_key: 'src-1:PT101',
    })

    expect(got).toMatchObject({ ok: true, entity: SOURCE.label })
    expect(write.mock.calls[0]?.[0]).toMatchObject({
      fieldKey: SOURCE.fieldKey,
      sourceKind: 'opcua',
      nodeKey: 'src-1:PT101',
    })
  })

  /** 验证指定非本页节点 ID 时拒绝写入。 */
  it('给的是别的节点时一律拒，不静默动本页', async () => {
    const { surface, write } = setup()

    await expect(
      surface.run(
        call('dashboard.write_binding', {
          node_id: 'other',
          field_key: SOURCE.fieldKey,
          node_key: 'src-1:PT101',
        }),
      ),
    ).rejects.toThrow(/other/)
    expect(write).not.toHaveBeenCalled()
  })

  /** 验证未知槽位键会拒绝写入。 */
  it('认不出的槽键一律拒', async () => {
    const { surface, write } = setup()

    await expect(
      surface.run(
        call('dashboard.write_binding', {
          field_key: 'nodeValues[99].value',
          node_key: 'src-1:x',
        }),
      ),
    ).rejects.toThrow(/nodeValues\[99\]/)
    expect(write).not.toHaveBeenCalled()
  })
})

/** 验证移除绑定的行为。 */
describe('解绑定', () => {
  /** 验证可以移除已存在的绑定。 */
  it('解掉一条已经有的', async () => {
    const { surface, drop } = setup({
      bindings: [point(SOURCE.fieldKey, 'src-1:PT101')],
    })

    const got = await run(surface, 'dashboard.remove_binding', {
      field_key: SOURCE.fieldKey,
    })

    expect(got.ok).toBe(true)
    expect(drop).toHaveBeenCalledWith(SOURCE.fieldKey)
  })

  /** 验证移除不存在的绑定时会抛出错误。 */
  it('本来就没绑的那一条不许静默成功', async () => {
    const { surface, drop } = setup()

    await expect(
      surface.run(
        call('dashboard.remove_binding', { field_key: SOURCE.fieldKey }),
      ),
    ).rejects.toThrow(/没有/)
    expect(drop).not.toHaveBeenCalled()
  })
})

/** 验证跨实体复制绑定的槽位匹配与写入行为。 */
describe('照抄绑定', () => {
  /** 验证同款节点间按槽位匹配并单批写入。 */
  it('两个同款节点之间按槽位对，行号差多少都不影响', async () => {
    const { surface, write, writeMany } = setup({
      bindings: [point(SOURCE.fieldKey, 'src-1:PT101')],
    })

    const plan = await run(surface, 'dashboard.copy_bindings', {
      from_entity_id: 'n1',
      to_entity_id: 'n2',
    })

    expect(plan.copied).toEqual([
      {
        from_field_key: SOURCE.fieldKey,
        to_field_key: TARGET?.fieldKey,
        source_kind: 'opcua',
        node_key: 'src-1:PT101',
        matched_by: 'by_label',
        is_overwrite: false,
      },
    ])
    expect(writeMany).toHaveBeenCalledTimes(1)
    expect(writeMany.mock.calls[0]?.[0]).toEqual([
      expect.objectContaining({
        fieldKey: TARGET?.fieldKey,
        nodeKey: 'src-1:PT101',
      }),
    ])
    expect(write).not.toHaveBeenCalled()
  })

  /** 验证无法匹配的行计入 skipped 且不触发写入。 */
  it('对不上的行进 skipped，绝不退回按行号硬抄', async () => {
    const { surface, write, writeMany } = setup({
      bindings: [point(SOURCE.fieldKey, 'src-1:PT101')],
    })

    const plan = await run(surface, 'dashboard.copy_bindings', {
      from_entity_id: 'n1',
      to_entity_id: 'e1',
    })

    expect(plan.copied).toEqual([])
    expect(plan.skipped).toEqual([
      { from_field_key: SOURCE.fieldKey, reason: '目标中未找到同名数据行。' },
    ])
    expect(write).not.toHaveBeenCalled()
    expect(writeMany).not.toHaveBeenCalled()
  })

  /** 验证 dry_run 模式返回复制计划但不执行写入。 */
  it('只看不动手时一条都不写', async () => {
    const { surface, write, writeMany } = setup({
      bindings: [point(SOURCE.fieldKey, 'src-1:PT101')],
    })

    const plan = await run(surface, 'dashboard.copy_bindings', {
      from_entity_id: 'n1',
      to_entity_id: 'n2',
      dry_run: true,
    })

    expect(plan.is_dry_run).toBe(true)
    expect((plan.copied as unknown[]).length).toBe(1)
    expect(write).not.toHaveBeenCalled()
    expect(writeMany).not.toHaveBeenCalled()
  })

  /** 验证目标实体不存在时抛出错误。 */
  it('认不出的实体一律抛，不交一份空计划', async () => {
    const { surface } = setup()

    await expect(
      surface.run(
        call('dashboard.copy_bindings', {
          from_entity_id: 'n1',
          to_entity_id: '不存在的',
        }),
      ),
    ).rejects.toThrow(/没有可绑的行/)
  })

  /** 验证未知对齐方式会明确报错。 */
  it('对齐方式认不出时直说，不默默当成按名字', async () => {
    const { surface } = setup()

    await expect(
      surface.run(
        call('dashboard.copy_bindings', {
          from_entity_id: 'n1',
          to_entity_id: 'n2',
          match: 'by_position',
        }),
      ),
    ).rejects.toThrow(/by_position/)
  })
})

/** 验证读取实时点位读数与状态归类的行为。 */
describe('读实时读数', () => {
  /** 验证空节点参数回退读取当前孪生。 */
  it.each([null, '', '   '])('空节点 %s 读取当前孪生', async (nodeId) => {
    const { surface } = setup()
    const result = await run(surface, 'dashboard.read_values', {
      node_id: nodeId,
      limit: 2,
    })
    expect(result.returned).toBe(2)
  })
  /** 验证有快照样本时回报数值与 has_value 状态。 */
  it('走的是画中画那一份快照缓存，取到什么报什么', async () => {
    const { surface } = setup({
      bindings: [point(SOURCE.fieldKey, 'src-1:PT101')],
      samples: {
        'src-1:PT101': {
          state: 'ok',
          value: 3.5,
          timestampMs: 7,
          quality: 'good',
        },
      },
    })

    const report = await run(surface, 'dashboard.read_values')

    const items = report.items as Record<string, unknown>[]
    expect(items[0]).toMatchObject({
      field_key: SOURCE.fieldKey,
      entity: SOURCE.label,
      value: 3.5,
      status: 'has_value',
    })
  })

  /** 验证已绑定但尚无首帧时状态为 waiting。 */
  it('订上了还没来第一帧是 waiting，不是取不到', async () => {
    const { surface } = setup({
      bindings: [point(SOURCE.fieldKey, 'src-1:PT101')],
    })

    const report = await run(surface, 'dashboard.read_values')

    const items = report.items as Record<string, unknown>[]
    expect(items[0]?.status).toBe('waiting')
  })

  /** 验证未配置来源时准确统计 unbound_count。 */
  it('一条来源都没配时数得出来', async () => {
    const { surface } = setup()

    const report = await run(surface, 'dashboard.read_values')

    expect(report.unbound_count).toBe((report.items as unknown[]).length)
  })

  /** 验证请求非本页节点 ID 时拒绝读取。 */
  it('别的节点一律拒，不拿本段的读数冒充', async () => {
    const { surface } = setup()

    await expect(
      surface.run(call('dashboard.read_values', { node_id: 'other' })),
    ).rejects.toThrow(/other/)
  })
})

/** 验证保存配置工具的成功与失败契约。 */
describe('落库', () => {
  /** 验证保存成功时返回保存后的版本号。 */
  it('保存成功回落库后的行版本', async () => {
    const { surface, save } = setup()

    const got = await run(surface, 'dashboard.save')

    expect(save).toHaveBeenCalledTimes(1)
    expect(got).toMatchObject({ ok: true, saved_version: 12 })
  })

  /** 验证保存失败时抛出错误并透传冲突消息。 */
  it('保存失败一律抛，冲突那句话原样带出去', async () => {
    const { surface } = setup({
      isSaved: false,
      message: '这张屏已被别人改过，请重新加载',
    })

    await expect(surface.run(call('dashboard.save', {}))).rejects.toThrow(
      /重新加载/,
    )
  })
})

/** 验证连线多子槽在读写与复制工具中的完整支持。 */
describe('连线多子槽绑定', () => {
  const TWO_EDGES: Twin2dConfig = normalizeTwin2dConfig({
    canvas: { width: 800, height: 600, grid: 20 },
    nodes: [
      { id: 'n1', styleId: 'water-tank', x: 10, y: 10, label: '1号水箱' },
      { id: 'n2', styleId: 'water-tank', x: 300, y: 10, label: '2号水箱' },
    ],
    edges: [
      {
        id: 'e1',
        from: { nodeId: 'n1' },
        to: { nodeId: 'n2' },
        label: '供水管',
      },
      {
        id: 'e2',
        from: { nodeId: 'n2' },
        to: { nodeId: 'n1' },
        label: '回水管',
      },
    ],
  })

  /** 验证连线三个子槽均支持读绑定、写绑定、读实时值与照抄绑定。 */
  it('读绑定、写绑定、读实时值与照抄绑定均完整支持连线三个子槽', async () => {
    const { surface, write, writeMany } = setup({
      config: TWO_EDGES,
      bindings: [
        point('edgeValues[0].active', 'src-1:E1_ON'),
        point('edgeValues[0].direction', 'src-1:E1_DIR'),
        point('edgeValues[0].value', 'src-1:E1_VAL'),
      ],
      samples: {
        'src-1:E1_ON': {
          state: 'ok',
          value: true,
          timestampMs: 10,
          quality: 'good',
        },
        'src-1:E1_DIR': {
          state: 'ok',
          value: -1,
          timestampMs: 10,
          quality: 'good',
        },
        'src-1:E1_VAL': {
          state: 'ok',
          value: 12.5,
          timestampMs: 10,
          quality: 'good',
        },
      },
    })

    const bound = await run(surface, 'dashboard.read_bindings', {
      slot_key: 'edgeValues',
    })
    const slots = bound.slots as {
      key: string
      row_count: number
      rows: { field_key: string; entity_id: string }[]
    }[]
    expect(slots[0]?.row_count).toBe(2)
    expect(slots[0]?.rows.map((row) => row.field_key)).toEqual([
      'edgeValues[0].active',
      'edgeValues[0].direction',
      'edgeValues[0].value',
      'edgeValues[1].active',
      'edgeValues[1].direction',
      'edgeValues[1].value',
    ])

    const writtenDir = await run(surface, 'dashboard.write_binding', {
      field_key: 'edgeValues[1].direction',
      node_key: 'src-1:E2_DIR',
    })
    const writtenVal = await run(surface, 'dashboard.write_binding', {
      field_key: 'edgeValues[1].value',
      node_key: 'src-1:E2_VAL',
    })
    expect(writtenDir).toMatchObject({
      ok: true,
      field_key: 'edgeValues[1].direction',
    })
    expect(writtenVal).toMatchObject({
      ok: true,
      field_key: 'edgeValues[1].value',
    })
    expect(write).toHaveBeenCalledTimes(2)

    const values = await run(surface, 'dashboard.read_values', {
      slot_key: 'edgeValues',
      entity_id: 'e1',
    })
    const items = values.items as {
      field_key: string
      value: unknown
      status: string
    }[]
    expect(items).toEqual([
      expect.objectContaining({
        field_key: 'edgeValues[0].active',
        value: true,
        status: 'has_value',
      }),
      expect.objectContaining({
        field_key: 'edgeValues[0].direction',
        value: -1,
        status: 'has_value',
      }),
      expect.objectContaining({
        field_key: 'edgeValues[0].value',
        value: 12.5,
        status: 'has_value',
      }),
    ])

    const plan = await run(surface, 'dashboard.copy_bindings', {
      from_entity_id: 'e1',
      to_entity_id: 'e2',
    })
    expect(plan.skipped).toEqual([])
    expect(plan.copied).toEqual([
      expect.objectContaining({
        from_field_key: 'edgeValues[0].active',
        to_field_key: 'edgeValues[1].active',
        node_key: 'src-1:E1_ON',
      }),
      expect.objectContaining({
        from_field_key: 'edgeValues[0].direction',
        to_field_key: 'edgeValues[1].direction',
        node_key: 'src-1:E1_DIR',
      }),
      expect.objectContaining({
        from_field_key: 'edgeValues[0].value',
        to_field_key: 'edgeValues[1].value',
        node_key: 'src-1:E1_VAL',
      }),
    ])
    expect(writeMany).toHaveBeenCalledTimes(1)
  })
})
