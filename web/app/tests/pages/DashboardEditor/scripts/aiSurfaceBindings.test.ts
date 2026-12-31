/**
 * @fileoverview AI 助手在大屏编辑器上的绑定读取、复制、实时读数与保存工具测试。
 */
import { computed } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { mount } from '@vue/test-utils'
import type {
  AssistantToolCall,
  DashboardNodePayload,
  ModuleManifest,
  PointSample,
} from '@dt/contracts'

import {
  useDashboardEditor,
  type DashboardEditor,
} from '@/composables/useDashboardEditor'
import type { CopyPlan } from '@/features/ai/copyBindings'
import type { SaveOutcome } from '@/features/ai/saveTool'
import type { AiSurface } from '@/features/ai/surfaces'
import type { ValueReport } from '@/features/ai/valueReport'
import { createEditorActions } from '@/pages/DashboardEditor/scripts/editorActions'
import { createArrangeActions } from '@/pages/DashboardEditor/scripts/editorArrange'
import { createEditorSurface } from '@/pages/DashboardEditor/scripts/aiSurface'

// 测试用单值槽模块清单
const MANIFEST: ModuleManifest = {
  type: 'demo',
  displayName: '实时数值卡',
  category: '演示',
  defaultSize: { width: 100, height: 50 },
  configSchema: [],
  bindings: [
    {
      key: 'itemValues',
      label: '读数',
      dataType: 'number',
      isArray: true,
      isEntityPinned: true,
      arrayFields: [{ key: 'value', label: '读数', dataType: 'number' }],
    },
  ],
  bindingRowLabels: () => ({
    'itemValues[0].value': { title: '温度', id: 'm-1' },
    'itemValues[1].value': { title: '压力', id: 'm-2' },
  }),
  bindingRowCounts: () => ({ itemValues: 2 }),
  component: () => Promise.resolve({ default: {} }),
}

// 测试用多子槽模块清单
const MULTI_SUB_MANIFEST: ModuleManifest = {
  type: 'multi-demo',
  displayName: '多子槽卡片',
  category: '演示',
  defaultSize: { width: 100, height: 50 },
  configSchema: [],
  bindings: [
    {
      key: 'cardValues',
      label: '卡片读数',
      dataType: 'number',
      isArray: true,
      isEntityPinned: true,
      arrayFields: [
        { key: 'value', label: '主值', dataType: 'number' },
        { key: 'aux', label: '副值', dataType: 'number' },
      ],
    },
  ],
  bindingRowLabels: () => ({
    'cardValues[0].value': { title: '温度', id: 'c-1' },
    'cardValues[1].value': { title: '压力', id: 'c-2' },
  }),
  bindingRowCounts: () => ({ cardValues: 2 }),
  component: () => Promise.resolve({ default: {} }),
}

/**
 * 构造测试用节点载荷。
 *
 * @param id 节点标识。
 * @param moduleType 模块类型。
 */
function node(id: string, moduleType = 'demo'): DashboardNodePayload {
  return {
    id,
    dashboardId: 'd1',
    parentId: null,
    clientKey: null,
    moduleType,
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
 *
 * @param name 工具名称。
 * @param args 工具参数。
 */
function call(name: string, args: Record<string, unknown>): AssistantToolCall {
  return { call_id: 'c1', name, arguments: args }
}

/** 测试环境装配选项。 */
interface Options {
  manifest?: ModuleManifest
  read?: (nodeKey: string) => PointSample | undefined
  save?: () => Promise<SaveOutcome>
  savedVersion?: () => number | null
}

/** 测试装配上下文对象。 */
interface Harness {
  editor: DashboardEditor
  surface: AiSurface
}

/**
 * 挂载编辑器上下文并初始化 AI Surface 实例。
 *
 * @param options 装配覆盖选项。
 */
function setup(options: Options = {}): Harness {
  const activeManifest = options.manifest ?? MANIFEST
  let editor!: DashboardEditor
  let surface!: AiSurface
  const host = defineComponent({
    /** 初始化编辑器状态与 AI Surface 实例。 */
    setup() {
      editor = useDashboardEditor(() => activeManifest)
      editor.reset([
        node('a', activeManifest.type),
        node('b', activeManifest.type),
      ])
      surface = createEditorSurface({
        editor,
        actions: createEditorActions({
          editor,
          dashboardId: () => 'd1',
          getManifest: () => activeManifest,
          design: () => ({ width: 1920, height: 1080 }),
        }),
        arrange: createArrangeActions({
          editor,
          getManifest: () => activeManifest,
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
        getManifest: () => activeManifest,
        readSample: options.read ?? (() => undefined),
        save:
          options.save ??
          (() => Promise.resolve({ isSaved: true, message: null })),
        savedVersion: options.savedVersion ?? (() => 7),
      })
      return () => h('div')
    },
  })
  mount(host)
  return { editor, surface }
}

/**
 * 通过绑定写入工具为节点字段设置点位。
 *
 * @param harness 测试装配上下文。
 * @param nodeId 目标节点标识。
 * @param fieldKey 绑定字段键。
 * @param nodeKey 点位键。
 */
async function bind(
  harness: Harness,
  nodeId: string,
  fieldKey: string,
  nodeKey: string,
): Promise<void> {
  await harness.surface.run(
    call('dashboard.write_binding', {
      node_id: nodeId,
      field_key: fieldKey,
      node_key: nodeKey,
    }),
  )
}

/** 验证绑定读取工具的筛选、分页、行信息展开与缺失节点校验。 */
describe('读绑定', () => {
  /** 验证实体筛选与分页参数正确传递并返回分页元信息。 */
  it('普通画布把实体筛选与续读窗口传给绑定清单', async () => {
    const { surface } = setup()
    const shot = await surface.run(
      call('dashboard.read_bindings', {
        node_id: 'a',
        slot_key: 'itemValues',
        entity_id: 'm-1',
        limit: 1,
      }),
    )
    expect(shot).toMatchObject({
      total: 1,
      returned: 1,
      has_more: false,
      next_offset: null,
      slots: [
        {
          key: 'itemValues',
          rows: [
            {
              field_key: 'itemValues[0].value',
              entity_id: 'm-1',
              node_key: null,
            },
          ],
        },
      ],
    })
  })

  /** 验证数组绑定槽位展开为带实体信息的绑定行。 */
  it('数组槽摊出行，每一行带着它喂的那个实体', async () => {
    const { surface } = setup()
    const shot = (await surface.run(
      call('dashboard.read_bindings', { node_id: 'a' }),
    )) as Record<string, unknown>
    expect(shot).toMatchObject({
      node_id: 'a',
      module_type: 'demo',
      node_label: '实时数值卡',
    })
    const slots = shot.slots as Record<string, unknown>[]
    const rows = slots[0]?.rows as Record<string, unknown>[]
    expect(rows[0]).toMatchObject({
      index: 0,
      field_key: 'itemValues[0].value',
      entity: '温度',
      entity_id: 'm-1',
      node_key: null,
    })
  })

  /** 验证未绑定的行也会返回且 node_key 为 null。 */
  it('没绑的行也出现，node_key 为 null', async () => {
    const harness = setup()
    await bind(harness, 'a', 'itemValues[0].value', 's:t1')
    const shot = (await harness.surface.run(
      call('dashboard.read_bindings', { node_id: 'a' }),
    )) as Record<string, unknown>
    const slots = shot.slots as Record<string, unknown>[]
    const rows = slots[0]?.rows as Record<string, unknown>[]
    expect(rows.map((row) => row.node_key)).toEqual(['s:t1', null])
  })

  /** 验证读取不存在的节点时抛出错误。 */
  it('画布上没有的节点一律抛', async () => {
    const { surface } = setup()
    await expect(
      surface.run(call('dashboard.read_bindings', { node_id: 'zzz' })),
    ).rejects.toThrow(/zzz/)
  })
})

/** 验证实时读数读取工具的分页、空节点范围处理、缓存读取与展示标签。 */
describe('读实时读数', () => {
  /** 验证默认分页与显式窗口分页均按对应契约返回结果。 */
  it('兼容未提供分页契约的服务：仍返回前200行；新版显式窗口读取20行', async () => {
    const { editor, surface } = setup()
    editor.reset(Array.from({ length: 110 }, (_, n) => node('s' + String(n))))
    expect(surface.capabilities).toContain(
      'capability.dashboard.read_values.v2',
    )
    expect(surface.tools).not.toContain('capability.dashboard.read_values.v2')
    const legacy = (await surface.run(
      call('dashboard.read_values', {}),
    )) as ValueReport
    expect(legacy.items).toHaveLength(200)
    expect(legacy.is_truncated).toBe(true)
    expect(legacy).not.toHaveProperty('next_offset')
    expect(legacy.items[0]).not.toHaveProperty('raw_value')
    const current = (await surface.run(
      call('dashboard.read_values', { offset: 0 }),
    )) as ValueReport
    expect(current.items).toHaveLength(20)
    expect(current.next_offset).toBe(20)
  })

  /** 验证空节点标识参数与省略一致并支持分页续读。 */
  it.each([null, '', '   '])(
    '空节点范围 %s 与省略一致，并支持续页',
    async (nodeId) => {
      const { surface } = setup()
      const first = (await surface.run(
        call('dashboard.read_values', { node_id: nodeId, limit: 2 }),
      )) as ValueReport
      const next = (await surface.run(
        call('dashboard.read_values', {
          node_id: nodeId,
          limit: 2,
          offset: first.next_offset,
        }),
      )) as ValueReport
      expect(first.returned).toBe(2)
      expect(first.has_more).toBe(true)
      expect(next.returned).toBe(2)
      expect(next.has_more).toBe(false)
    },
  )
  /** 验证读数工具直接从快照读取回调获取数值。 */
  it('读的是画布那份快照缓存，不另发请求', async () => {
    const read = vi.fn(() => ({
      state: 'ok' as const,
      value: 36.5,
      timestampMs: Date.UTC(2026, 7, 28),
      quality: 'good' as const,
    }))
    const harness = setup({ read })
    await bind(harness, 'a', 'itemValues[0].value', 's:t1')
    const found = (await harness.surface.run(
      call('dashboard.read_values', { node_id: 'a' }),
    )) as ValueReport
    expect(read).toHaveBeenCalledWith('s:t1')
    expect(found.items[0]).toMatchObject({ status: 'has_value', value: 36.5 })
  })

  /** 验证已绑定但无数据时状态标记为 waiting。 */
  it('订上了还没来第一帧是 waiting，不是取不到', async () => {
    const harness = setup()
    await bind(harness, 'a', 'itemValues[0].value', 's:t1')
    const found = (await harness.surface.run(
      call('dashboard.read_values', { node_id: 'a' }),
    )) as ValueReport
    expect(found.items[0]?.status).toBe('waiting')
    expect(found.unbound_count).toBe(1)
  })

  /** 验证未指定节点时读取整屏并在行名前缀节点名称。 */
  it('不给 node_id 就整屏，行名前面缀节点名以免分不出是哪一块', async () => {
    const harness = setup()
    const found = (await harness.surface.run(
      call('dashboard.read_values', {}),
    )) as ValueReport
    expect(found.items).toHaveLength(4)
    expect(found.items[0]?.entity).toBe('实时数值卡 · 温度')
  })

  /** 验证整屏读取时不同节点的同名字段各自保留绑定结果。 */
  it('整屏时两块卡片上同名的 fieldKey 各读各的绑定，不互相盖', async () => {
    const harness = setup()
    await bind(harness, 'a', 'itemValues[0].value', 's:t1')
    await bind(harness, 'b', 'itemValues[0].value', 's:t2')
    const found = (await harness.surface.run(
      call('dashboard.read_values', {}),
    )) as ValueReport
    const bound = found.items.filter((one) => one.node_key !== null)
    expect(bound.map((one) => one.node_key)).toEqual(['s:t1', 's:t2'])
  })

  /** 验证指定单个节点读取时行名不添加节点名前缀。 */
  it('只读一个节点时不缀节点名', async () => {
    const harness = setup()
    const found = (await harness.surface.run(
      call('dashboard.read_values', { node_id: 'a' }),
    )) as ValueReport
    expect(found.items[0]?.entity).toBe('温度')
  })
})

/** 验证复制绑定工具的匹配、试运行、撤销粒度、覆盖与异常处理。 */
describe('照抄绑定', () => {
  /** 验证按名称匹配时将源节点绑定复制至目标节点。 */
  it('按名字对上就把取数来源抄过去', async () => {
    const harness = setup()
    await bind(harness, 'a', 'itemValues[0].value', 's:t1')
    const found = (await harness.surface.run(
      call('dashboard.copy_bindings', {
        from_node_id: 'a',
        to_node_id: 'b',
      }),
    )) as CopyPlan
    expect(found.copied[0]).toMatchObject({
      from_field_key: 'itemValues[0].value',
      to_field_key: 'itemValues[0].value',
      node_key: 's:t1',
      matched_by: 'by_label',
      is_overwrite: false,
    })
    const target = harness.editor.nodes.value.find((one) => one.id === 'b')
    expect(target?.bindings[0]?.nodeKey).toBe('s:t1')
  })

  /** 验证 dry_run 模式仅返回计划结果不修改目标节点。 */
  it('只看不动手时一条都不写进目标', async () => {
    const harness = setup()
    await bind(harness, 'a', 'itemValues[0].value', 's:t1')
    const found = (await harness.surface.run(
      call('dashboard.copy_bindings', {
        from_node_id: 'a',
        to_node_id: 'b',
        dry_run: true,
      }),
    )) as CopyPlan
    expect(found.is_dry_run).toBe(true)
    expect(found.copied).toHaveLength(1)
    const target = harness.editor.nodes.value.find((one) => one.id === 'b')
    expect(target?.bindings).toEqual([])
  })

  /** 验证批量复制绑定作为单条撤销记录回滚。 */
  it('整批只压一笔撤销：一次 Ctrl+Z 整个退回', async () => {
    const harness = setup()
    await bind(harness, 'a', 'itemValues[0].value', 's:t1')
    await bind(harness, 'a', 'itemValues[1].value', 's:p1')
    await harness.surface.run(
      call('dashboard.copy_bindings', { from_node_id: 'a', to_node_id: 'b' }),
    )
    harness.editor.undo()
    const target = harness.editor.nodes.value.find((one) => one.id === 'b')
    expect(target?.bindings).toEqual([])
  })

  /** 验证执行复制绑定后选中目标节点。 */
  it('动手之前先选中目标节点：用户要看见助手在动哪一个', async () => {
    const harness = setup()
    await bind(harness, 'a', 'itemValues[0].value', 's:t1')
    await harness.surface.run(
      call('dashboard.copy_bindings', { from_node_id: 'a', to_node_id: 'b' }),
    )
    expect(harness.editor.selectedId.value).toBe('b')
  })

  /** 验证覆盖已有绑定时标记覆盖状态并复用原绑定标识。 */
  it('盖掉目标原有绑定时标出来，并沿用那条绑定的 id', async () => {
    const harness = setup()
    await bind(harness, 'a', 'itemValues[0].value', 's:t1')
    await bind(harness, 'b', 'itemValues[0].value', 's:old')
    const before = harness.editor.nodes.value.find((one) => one.id === 'b')
    const keptId = before?.bindings[0]?.id
    const found = (await harness.surface.run(
      call('dashboard.copy_bindings', { from_node_id: 'a', to_node_id: 'b' }),
    )) as CopyPlan
    expect(found.copied[0]?.is_overwrite).toBe(true)
    const target = harness.editor.nodes.value.find((one) => one.id === 'b')
    expect(target?.bindings[0]?.id).toBe(keptId)
    expect(target?.bindings[0]?.nodeKey).toBe('s:t1')
  })

  /** 验证源节点与目标节点相同时抛出错误。 */
  it('源与目标是同一个节点时直说，不空跑一趟', async () => {
    const { surface } = setup()
    await expect(
      surface.run(
        call('dashboard.copy_bindings', {
          from_node_id: 'a',
          to_node_id: 'a',
        }),
      ),
    ).rejects.toThrow(/同一个节点/)
  })

  /** 验证不支持的匹配策略抛出错误。 */
  it('认不出的对齐方式一律抛，不默默当成按名字', async () => {
    const { surface } = setup()
    await expect(
      surface.run(
        call('dashboard.copy_bindings', {
          from_node_id: 'a',
          to_node_id: 'b',
          match: 'by_name',
        }),
      ),
    ).rejects.toThrow(/by_name/)
  })

  /** 验证多子槽模块按名称复制时主副子槽均正确对应写入。 */
  it('多子槽模块默认按名称照抄时主副子槽各自对齐并写入目标节点', async () => {
    const harness = setup({ manifest: MULTI_SUB_MANIFEST })
    await bind(harness, 'a', 'cardValues[0].value', 's:t1')
    await bind(harness, 'a', 'cardValues[0].aux', 's:t1_aux')
    const found = (await harness.surface.run(
      call('dashboard.copy_bindings', {
        from_node_id: 'a',
        to_node_id: 'b',
      }),
    )) as CopyPlan
    expect(found.skipped).toEqual([])
    expect(
      found.copied.map((one) => [
        one.from_field_key,
        one.to_field_key,
        one.node_key,
      ]),
    ).toEqual([
      ['cardValues[0].value', 'cardValues[0].value', 's:t1'],
      ['cardValues[0].aux', 'cardValues[0].aux', 's:t1_aux'],
    ])
    const target = harness.editor.nodes.value.find((one) => one.id === 'b')
    expect(
      new Map(target?.bindings.map((one) => [one.fieldKey, one.nodeKey])),
    ).toEqual(
      new Map([
        ['cardValues[0].value', 's:t1'],
        ['cardValues[0].aux', 's:t1_aux'],
      ]),
    )
  })
})

/** 验证保存工具的成功回执与失败抛错行为。 */
describe('落库', () => {
  /** 验证保存成功时调用保存回调并返回最新行版本。 */
  it('走页面现有的保存路径，并回执落库后的行版本', async () => {
    const save = vi.fn(() => Promise.resolve({ isSaved: true, message: null }))
    const { surface } = setup({ save, savedVersion: () => 9 })
    const found = await surface.run(call('dashboard.save', {}))
    expect(save).toHaveBeenCalledTimes(1)
    expect(found).toMatchObject({ ok: true, saved_version: 9 })
  })

  /** 验证保存失败时抛出对应错误消息。 */
  it('冲突时抛出那句原因，不静默成功', async () => {
    const { surface } = setup({
      save: () => Promise.resolve({ isSaved: false, message: '版本旧了' }),
    })
    await expect(surface.run(call('dashboard.save', {}))).rejects.toThrow(
      '版本旧了',
    )
  })
})

/** 验证编辑器 AI Surface 注册的工具清单完整性。 */
describe('工具清单', () => {
  /** 验证四个核心编辑工具均已登记在工具清单中。 */
  it('四个新工具都在这一页的清单里，名字与规格书逐字相同', () => {
    const { surface } = setup()
    expect(surface.tools).toContain('dashboard.save')
    expect(surface.tools).toContain('dashboard.read_values')
    expect(surface.tools).toContain('dashboard.copy_bindings')
    expect(surface.tools).toContain('dashboard.read_bindings')
  })
})
