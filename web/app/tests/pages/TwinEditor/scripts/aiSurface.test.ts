/**
 * @fileoverview 验证孪生编辑器助手工具面的实体查询、配置修改、绑定读写与照抄、实时值读取、保存及截图契约。
 */
import { describe, expect, it, vi } from 'vitest'
import type {
  AssistantToolCall,
  BindingPayload,
  PointSample,
} from '@dt/contracts'
import { normalizeTwinConfig, type TwinConfig } from '@dt/twin-config'

import { createBinding } from '@/features/dashboard/editorDoc'
import { createTwinSurface } from '@/pages/TwinEditor/scripts/aiSurface'
import type { TwinSurfaceDeps } from '@/pages/TwinEditor/scripts/aiSurface'
import { TWIN_SELECT_MODEL } from '@/pages/TwinEditor/scripts/types'
import type { TwinSelection } from '@/pages/TwinEditor/scripts/types'

const captureCanvas = vi.hoisted(() => vi.fn())

vi.mock('@/features/ai/captureWithGl', () => ({ captureCanvas }))

/** 构造含部件、锚点、多块信息牌与文件夹的测试孪生配置。 */
function config(): TwinConfig {
  return normalizeTwinConfig({
    parts: [
      {
        id: 'part-1',
        name: '1号冷水机组',
        nodes: ['Chiller_01'],
        look: { opacity: 1, color: '#ffffff', blend: 0.8, glow: 0 },
      },
    ],
    anchors: [
      { id: 'a1', name: '1号机组出口' },
      { id: 'a2', name: '2号机组出口' },
    ],
    panels: [
      {
        id: 'p1',
        name: '1号机组',
        fields: [
          { key: 'temp', label: '温度' },
          { key: 'flow', label: '流量' },
        ],
      },
      {
        id: 'p2',
        name: '2号机组',
        fields: [
          { key: 'temp', label: '温度' },
          { key: 'press', label: '压力' },
        ],
      },
    ],
    folders: [
      {
        id: 'cold-station',
        kind: 'parts',
        name: '冷站设备',
        itemIds: ['part-1'],
      },
      {
        id: 'spares',
        kind: 'parts',
        name: '备用设备',
        itemIds: [],
      },
      {
        id: 'outlets',
        kind: 'anchors',
        name: '出口测点',
        itemIds: ['a1'],
      },
    ],
  })
}

/**
 * 构造助手工具调用载荷。
 * @param name 工具名称
 * @param args 工具参数
 */
function call(name: string, args: Record<string, unknown>): AssistantToolCall {
  return { call_id: 'c1', name, arguments: args }
}

/**
 * 构造测点绑定载荷。
 * @param fieldKey 绑定字段键
 * @param nodeKey 测点标识
 */
function point(fieldKey: string, nodeKey: string): BindingPayload {
  return {
    ...createBinding('n1', fieldKey),
    sourceKind: 'opcua',
    nodeKey,
  }
}

/** 助手工具面测试夹具初始化选项。 */
interface SetupOptions {
  bindings?: BindingPayload[]
  selection?: TwinSelection
  isSaved?: boolean
  message?: string | null
  samples?: Readonly<Record<string, PointSample>>
  config?: TwinConfig | null
}

/**
 * 构建孪生助手工具面及依赖替身。
 * @param options 初始绑定、选区、配置与保存状态选项
 */
function setup(options: SetupOptions = {}) {
  let currentConfig = ('config' in options ? options.config : config()) ?? null
  const bindings = [...(options.bindings ?? [])]
  const write = vi.fn<(binding: BindingPayload) => void>((one) => {
    const at = bindings.findIndex((item) => item.fieldKey === one.fieldKey)
    if (at < 0) bindings.push(one)
    else bindings.splice(at, 1, one)
  })
  const writeMany = vi.fn<(list: readonly BindingPayload[]) => void>()
  const drop = vi.fn<(fieldKey: string) => void>()
  const save = vi.fn(() =>
    Promise.resolve({
      isSaved: options.isSaved ?? true,
      message: options.message ?? null,
    }),
  )
  const stageEl = document.createElement('div')
  const patchConfig = vi.fn<(next: TwinConfig) => void>((next) => {
    currentConfig = next
  })
  const deps: TwinSurfaceDeps = {
    config: () => currentConfig,
    patchConfig,
    bindings: () => bindings,
    write,
    writeMany,
    drop,
    nodeId: () => 'n1',
    nodeLabel: () => '厂区三维',
    moduleType: () => 'twin-view',
    selection: () => options.selection ?? TWIN_SELECT_MODEL,
    stage: () => stageEl,
    read: (nodeKey) => options.samples?.[nodeKey],
    save,
    savedVersion: () => 7,
  }
  return {
    surface: createTwinSurface(deps),
    write,
    writeMany,
    drop,
    save,
    stageEl,
    patchConfig,
  }
}

/**
 * 调用指定助手工具并返回对象结果。
 * @param surface 助手工具面实例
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

/** 验证读取画布快照与当前选区信息契约。 */
describe('读场景', () => {
  /** 验证空节点标识会回退读取当前孪生节点。 */
  it.each([null, '', '   '])('空节点 %s 读取当前孪生', async (nodeId) => {
    const { surface } = setup()
    const result = await run(surface, 'dashboard.read_values', {
      node_id: nodeId,
      limit: 2,
    })
    expect(result.returned).toBe(2)
  })
  /** 验证快照返回各类实体数量与就绪状态。 */
  it('给出各类实体的条数与已绑数', async () => {
    const { surface } = setup()

    const shot = await run(surface, 'dashboard.read_canvas')

    expect(shot).toMatchObject({ is_ready: true, anchor_count: 2 })
  })

  /** 验证配置未就绪时快照标记未就绪。 */
  it('配置还没读出来时如实说', async () => {
    const { surface } = setup({ config: null })

    const shot = await run(surface, 'dashboard.read_canvas')

    expect(shot.is_ready).toBe(false)
  })

  /** 验证快照包含当前选中实体及其文件夹信息。 */
  it('带上用户此刻选中的那一个，名字就是大纲上那一行', async () => {
    const { surface } = setup({ selection: { kind: 'parts', id: 'part-1' } })

    const shot = await run(surface, 'dashboard.read_canvas')

    expect(shot.selected_id).toBe('part-1')
    expect(shot.selected_ids).toEqual(['part-1'])
    expect(shot.selected_section).toBe('parts')
    expect(shot.selected).toEqual([
      {
        kind: 'part',
        section: 'parts',
        id: 'part-1',
        name: '1号冷水机组',
        folder: {
          section: 'parts',
          folder_id: 'cold-station',
          name: '冷站设备',
        },
      },
    ])
  })

  /** 验证选中单例配置项时不伪造实体标识。 */
  it('选中的是单例段时如实说是哪一档，不硬造一个 id', async () => {
    const { surface } = setup({ selection: { kind: 'roam' } })

    const shot = await run(surface, 'dashboard.read_canvas')

    expect(shot.selected_section).toBe('roam')
    expect(shot.selected_id).toBeNull()
    expect(shot.selected).toEqual([])
  })
})

/** 验证场景实体与文件夹的查询、修改与诊断契约。 */
describe('配置场景实体', () => {
  /** 验证根目录部件支持空文件夹筛选条件。 */
  it.each(['', null])('根目录部件允许空目录筛选 %s', async (folderId) => {
    const { surface } = setup({
      config: normalizeTwinConfig({
        parts: [{ id: 'compressor-1', name: '空压机1' }],
      }),
    })

    const folders = await run(surface, 'twin.list_folders', {
      section: 'parts',
    })
    expect(folders.folders).toEqual([])
    const listed = await run(surface, 'twin.list_entities', {
      section: 'parts',
      keyword: '空压机1',
      folder_id: folderId,
    })

    expect(listed).toMatchObject({
      applied_folder_id: null,
      items: [{ id: 'compressor-1', name: '空压机1', folder: null }],
      total: 1,
      has_more: false,
    })
  })

  /** 验证未指定文件夹筛选时返回全部实体。 */
  it.each(['', null, undefined])(
    '未限定目录 %s 时保留文件夹内及根目录实体',
    async (folderId) => {
      const { surface } = setup()

      const listed = await run(surface, 'twin.list_entities', {
        section: 'anchors',
        folder_id: folderId,
      })

      expect(listed).toMatchObject({
        applied_folder_id: null,
        total: 2,
        items: [
          { id: 'a1', folder: { folder_id: 'outlets' } },
          { id: 'a2', folder: null },
        ],
      })
    },
  )

  /** 验证目录筛选参数拒绝非法类型。 */
  it.each([
    { folderId: 0 },
    { folderId: false },
    { folderId: [] },
    { folderId: {} },
  ])('目录筛选拒绝错误类型 $folderId', async ({ folderId }) => {
    const { surface } = setup()

    await expect(
      surface.run(
        call('twin.list_entities', { section: 'parts', folder_id: folderId }),
      ),
    ).rejects.toThrow(/folder_id/)
  })

  /** 验证未知目录标识提示省略目录筛选后重试。 */
  it('未知目录提示省略筛选继续查找实体', async () => {
    const { surface } = setup()

    await expect(
      surface.run(
        call('twin.list_entities', {
          section: 'parts',
          folder_id: '__unfiled__',
        }),
      ),
    ).rejects.toThrow(/省略 folder_id/)
  })

  /** 验证空目录筛选不放宽必填实体标识和类别校验。 */
  it('目录空值兼容不放宽必填实体身份和类别', async () => {
    const { surface } = setup()

    await expect(
      surface.run(call('twin.read_entity', { section: 'parts', id: '' })),
    ).rejects.toThrow(/id 必须是非空文本/)
    await expect(
      surface.run(call('twin.list_entities', { section: '', folder_id: '' })),
    ).rejects.toThrow(/section/)
  })

  /** 验证文件夹列表接口返回各类别文件夹与成员数量。 */
  it('一次列出六类文件夹的可复用身份与成员数', async () => {
    const { surface } = setup()

    const listed = await run(surface, 'twin.list_folders')

    expect(listed).toMatchObject({
      schema_version: 2,
      folders: [
        { section: 'parts', folder_id: 'cold-station', item_count: 1 },
        { section: 'parts', folder_id: 'spares', item_count: 0 },
        { section: 'anchors', folder_id: 'outlets', item_count: 1 },
      ],
    })
  })

  /** 验证未筛选实体列表保留未归夹实体并将筛选回显为空。 */
  it('未筛选的实体列表回显空筛选与未分类实体', async () => {
    const { surface } = setup()

    const listed = await run(surface, 'twin.list_entities', {
      section: 'anchors',
    })

    expect(listed).toMatchObject({
      schema_version: 2,
      section: 'anchors',
      applied_folder_id: null,
      is_truncated: false,
    })
    expect(listed.items).toContainEqual({
      id: 'a2',
      name: '2号机组出口',
      folder: null,
    })
  })

  /** 验证先获取实体摘要再按标识读取完整配置。 */
  it('先列带文件夹分类的名片，再按 id 读取部件完整配置', async () => {
    const { surface } = setup()

    const listed = await run(surface, 'twin.read_config', {
      section: 'parts',
    })
    expect(listed.folder_count).toBe(2)
    expect(listed.has_more).toBe(false)
    expect(listed.items).toEqual([
      {
        id: 'part-1',
        name: '1号冷水机组',
        folder: { id: 'cold-station', name: '冷站设备' },
      },
    ])

    const detail = await run(surface, 'twin.read_entity', {
      section: 'parts',
      id: 'part-1',
    })
    expect(detail.folder).toEqual({
      section: 'parts',
      folder_id: 'cold-station',
      name: '冷站设备',
    })
    expect(detail.config).toEqual(
      expect.objectContaining({
        id: 'part-1',
        nodes: ['Chiller_01'],
        look: expect.objectContaining({ color: '#ffffff' }),
      }),
    )
  })

  /** 验证未分类实体返回空文件夹字段。 */
  it('未分类实体显式返回空文件夹', async () => {
    const { surface } = setup()

    const listed = await run(surface, 'twin.read_config', {
      section: 'anchors',
    })

    expect(listed.items).toEqual([
      {
        id: 'a1',
        name: '1号机组出口',
        folder: { id: 'outlets', name: '出口测点' },
      },
      { id: 'a2', name: '2号机组出口', folder: null },
    ])
  })

  /** 验证文件夹归属同时按类别与标识匹配。 */
  it('文件夹归属同时按实体类别与 id 匹配', async () => {
    const sharedId = normalizeTwinConfig({
      parts: [{ id: 'same', name: '循环泵' }],
      anchors: [{ id: 'same', name: '循环泵温度' }],
      folders: [
        {
          id: 'equipment',
          kind: 'parts',
          name: '设备',
          itemIds: ['same'],
        },
        {
          id: 'measurements',
          kind: 'anchors',
          name: '测点',
          itemIds: ['same'],
        },
      ],
    })
    const { surface } = setup({ config: sharedId })

    const parts = await run(surface, 'twin.read_config', { section: 'parts' })
    const anchors = await run(surface, 'twin.read_config', {
      section: 'anchors',
    })

    expect(parts.items).toEqual([
      {
        id: 'same',
        name: '循环泵',
        folder: { id: 'equipment', name: '设备' },
      },
    ])
    expect(anchors.items).toEqual([
      {
        id: 'same',
        name: '循环泵温度',
        folder: { id: 'measurements', name: '测点' },
      },
    ])
  })

  /** 验证按文件夹筛选后再应用上限并保持文档序。 */
  it('按文件夹筛选后再应用名片上限，并保持实体文档序', async () => {
    const parts = Array.from({ length: 102 }, (_, index) => ({
      id: `part-${String(index + 1)}`,
      name: `部件 ${String(index + 1)}`,
    }))
    const categorized = normalizeTwinConfig({
      parts,
      folders: [
        {
          id: 'late-category',
          kind: 'parts',
          name: '后段设备',
          itemIds: ['part-102', 'part-101'],
        },
      ],
    })
    const { surface } = setup({ config: categorized })

    const listed = await run(surface, 'twin.read_config', {
      section: 'parts',
      folder_id: 'late-category',
    })

    expect(listed.items).toEqual([
      {
        id: 'part-101',
        name: '部件 101',
        folder: { id: 'late-category', name: '后段设备' },
      },
      {
        id: 'part-102',
        name: '部件 102',
        folder: { id: 'late-category', name: '后段设备' },
      },
    ])
    expect(listed.is_truncated).toBe(false)

    const versioned = await run(surface, 'twin.list_entities', {
      section: 'parts',
      folder_id: 'late-category',
    })
    expect(versioned).toMatchObject({
      schema_version: 2,
      applied_folder_id: 'late-category',
      items: [{ id: 'part-101' }, { id: 'part-102' }],
      is_truncated: false,
    })
  })

  /** 验证拒绝将文件夹筛选用于不兼容的类别、单例或详情查询。 */
  it('拒绝把文件夹筛选用于错误类别、单例或实体详情', async () => {
    const { surface } = setup()

    for (const args of [
      { section: 'parts', folder_id: 'outlets' },
      { section: 'model', folder_id: 'cold-station' },
      { section: 'parts', id: 'part-1', folder_id: 'cold-station' },
    ]) {
      await expect(
        surface.run(call('twin.read_config', args)),
      ).rejects.toThrow()
    }
    await expect(
      surface.run(call('twin.list_entities', { section: 'model' })),
    ).rejects.toThrow()
  })

  /** 验证部分更新会深合并并归一化配置。 */
  it('深合并部件叶子并把归一化结果压入撤销入口', async () => {
    const { surface, patchConfig } = setup()

    const changed = await run(surface, 'twin.patch_config', {
      section: 'parts',
      id: 'part-1',
      patch: { look: { opacity: 0.45, glow: 9 } },
    })

    expect(changed.changed).toBe(true)
    expect(changed.config).toEqual(
      expect.objectContaining({
        look: {
          opacity: 0.45,
          color: '#ffffff',
          blend: 0.8,
          glow: 3,
        },
      }),
    )
    expect(patchConfig).toHaveBeenCalledOnce()
  })

  /** 验证数组整段替换且单例配置支持叶子合并。 */
  it('数组整段替换，单例配置同样按叶子合并', async () => {
    const { surface } = setup()
    await run(surface, 'twin.patch_config', {
      section: 'parts',
      id: 'part-1',
      patch: { nodes: ['Chiller_01', 'Pump_01'] },
    })
    const model = await run(surface, 'twin.patch_config', {
      section: 'model',
      patch: { scale: 1.5, animations: { speed: 0.5 } },
    })
    expect(model.config).toEqual(
      expect.objectContaining({
        scale: 1.5,
        animations: expect.objectContaining({ speed: 0.5 }),
      }),
    )
    const part = await run(surface, 'twin.read_config', {
      section: 'parts',
      id: 'part-1',
    })
    expect(part.config).toEqual(
      expect.objectContaining({ nodes: ['Chiller_01', 'Pump_01'] }),
    )
  })

  /** 验证写入多状态配置后回执与读回保留完整状态列表。 */
  it('助手写入多个状态后回执和实体读回保留完整列表', async () => {
    const { surface, patchConfig } = setup()
    const states = [
      { id: 'on', value: '1', label: '运行', tone: 'success' },
      { id: 'off', value: '0', label: '停止', tone: 'neutral' },
      { id: 'standby', value: '2', label: '待机', tone: 'warning' },
      { id: 'fault', value: '3', label: '故障', tone: 'danger' },
    ]
    const changed = await run(surface, 'twin.patch_config', {
      section: 'panels',
      id: 'p1',
      patch: {
        fields: [
          {
            key: 'temp',
            label: '设备状态',
            kind: 'status',
            state: { states, unknownLabel: '未接入' },
          },
          { key: 'flow', label: '流量' },
        ],
      },
    })
    const readback = await run(surface, 'twin.read_entity', {
      section: 'panels',
      id: 'p1',
    })
    expect(changed.changed).toBe(true)
    expect(readback.config).toEqual(changed.config)
    expect(readback.config).toMatchObject({
      fields: [{ state: { states, unknownLabel: '未接入' } }, { key: 'flow' }],
    })
    expect(patchConfig).toHaveBeenCalledOnce()
  })

  /** 验证诊断工具报告当前草稿中的跨字段问题。 */
  it('诊断当前草稿里的跨字段问题', async () => {
    const { surface } = setup()
    await run(surface, 'twin.patch_config', {
      section: 'parts',
      id: 'part-1',
      patch: { click: { near: 'detail' } },
    })

    const got = await run(surface, 'twin.diagnose')

    expect(got.issue_count).toBeGreaterThan(0)
    expect(JSON.stringify(got.issues)).toContain('part-detail-empty')
  })

  /** 验证拒绝未知字段、修改标识、缺失实体与非法参数。 */
  it('拒绝未知字段、改 id、缺实体和错误参数形状', async () => {
    const { surface } = setup()
    for (const args of [
      { section: 'parts', id: 'part-1', patch: { id: 'part-2' } },
      { section: 'parts', id: 'part-1', patch: { look: { metalness: 1 } } },
      { section: 'parts', patch: { name: '缺 id' } },
      { section: 'parts', id: 'missing', patch: { name: '不存在' } },
      { section: 'model', id: 'unexpected', patch: { scale: 2 } },
      { section: 'model', patch: {} },
      { section: 'model', patch: 'bad' },
      { section: 'unknown', patch: { name: 'bad' } },
    ]) {
      await expect(
        surface.run(call('twin.patch_config', args)),
      ).rejects.toThrow()
    }
  })

  /** 验证配置未加载时读写与诊断均抛出异常。 */
  it('配置尚未加载时不假装读写成功', async () => {
    const { surface } = setup({ config: null })
    await expect(
      surface.run(call('twin.read_config', { section: 'parts' })),
    ).rejects.toThrow('还没读出来')
    await expect(surface.run(call('twin.diagnose', {}))).rejects.toThrow(
      '还没读出来',
    )
  })
})

/** 验证读取绑定信息时按实体名称与槽键返回数据。 */
describe('读绑定', () => {
  /** 验证按实体读取详情字段绑定时保留真实槽键和已有绑定。 */
  it('按实体读取超过清单上限的详情字段并保留真实槽键与现有绑定', async () => {
    const scene = normalizeTwinConfig({
      panels: [
        {
          id: 'panel',
          fields: Array.from({ length: 150 }, (_, index) => ({
            key: `f${String(index)}`,
            label: `读数${String(index)}`,
          })),
        },
      ],
      parts: [
        {
          id: 'chiller-1',
          name: '制冷机1#',
          detail: { fields: [{ key: 'temperature', label: '出水温度' }] },
        },
      ],
    })
    const { surface, write, save } = setup({
      config: scene,
      bindings: [point('partFieldValues[0].value', 'src:CHILLER1_TT')],
    })
    const shot = await run(surface, 'dashboard.read_bindings', {
      node_id: 'n1',
      entity_id: 'chiller-1',
      slot_key: 'partFieldValues',
    })
    expect(shot).toMatchObject({
      slots: [
        {
          key: 'partFieldValues',
          rows: [
            {
              field_key: 'partFieldValues[0].value',
              entity: '制冷机1# · 出水温度',
              entity_id: 'chiller-1::temperature',
              node_key: 'src:CHILLER1_TT',
            },
          ],
        },
      ],
      is_truncated: false,
    })
    expect(write).not.toHaveBeenCalled()
    expect(save).not.toHaveBeenCalled()
  })

  /** 验证每行绑定信息包含对应实体名称与标识。 */
  it('每一行都带着它喂的那个实体的名字', async () => {
    const { surface } = setup()

    const shot = await run(surface, 'dashboard.read_bindings')

    const slots = shot.slots as Record<string, unknown>[]
    const anchors = slots.find((one) => one.key === 'anchorValues')
    const rows = anchors?.rows as Record<string, unknown>[]
    expect(rows[0]).toMatchObject({
      field_key: 'anchorValues[0].value',
      entity: '1号机组出口',
      entity_id: 'a1',
      node_key: null,
    })
  })

  /** 验证已绑定行返回对应测点标识。 */
  it('已经绑上的那一行带出点位身份', async () => {
    const { surface } = setup({
      bindings: [point('anchorValues[1].value', 'src:K1_TT02')],
    })

    const shot = await run(surface, 'dashboard.read_bindings')

    const slots = shot.slots as Record<string, unknown>[]
    const rows = slots.find((one) => one.key === 'anchorValues')
      ?.rows as Record<string, unknown>[]
    expect(rows[1]?.node_key).toBe('src:K1_TT02')
  })

  /** 验证绑定槽位返回展示标签而非内部槽键。 */
  it('槽名是清单上那一个，不是槽键', async () => {
    const { surface } = setup()

    const shot = await run(surface, 'dashboard.read_bindings')

    const slots = shot.slots as Record<string, unknown>[]
    expect(slots.find((one) => one.key === 'panelValues')?.label).toBe(
      '信息牌字段',
    )
  })
})

/** 验证写入绑定及参数校验契约。 */
describe('写绑定', () => {
  /** 验证合法写绑定会写入动作层并返回目标实体名。 */
  it('落到动作层上，并回报绑的是哪个实体', async () => {
    const { surface, write } = setup()

    const got = await run(surface, 'dashboard.write_binding', {
      field_key: 'anchorValues[1].value',
      node_key: 'src:K1_TT02',
    })

    expect(got.entity).toBe('2号机组出口')
    expect(write).toHaveBeenCalledTimes(1)
    expect(write.mock.calls[0]?.[0]).toMatchObject({
      fieldKey: 'anchorValues[1].value',
      sourceKind: 'opcua',
      nodeKey: 'src:K1_TT02',
    })
  })

  /** 验证拒绝未知槽键而不产生无效绑定。 */
  it('认不出的槽键一律拒，不留下一条谁都不喂的绑定', async () => {
    const { surface, write } = setup()

    await expect(
      surface.run(
        call('dashboard.write_binding', {
          field_key: 'anchorValues[9].value',
          node_key: 'src:x',
        }),
      ),
    ).rejects.toThrow(/anchorValues\[9\]/)
    expect(write).not.toHaveBeenCalled()
  })

  /** 验证拒绝向非当前节点写入绑定。 */
  it('给的是别的节点时一律拒，不静默动本段', async () => {
    const { surface, write } = setup()

    await expect(
      surface.run(
        call('dashboard.write_binding', {
          node_id: 'n2',
          field_key: 'anchorValues[0].value',
          node_key: 'src:x',
        }),
      ),
    ).rejects.toThrow(/n2/)
    expect(write).not.toHaveBeenCalled()
  })

  /** 验证缺少测点标识时拒绝写入。 */
  it('少了点位身份就抛', async () => {
    const { surface } = setup()

    await expect(
      surface.run(
        call('dashboard.write_binding', {
          field_key: 'anchorValues[0].value',
        }),
      ),
    ).rejects.toThrow(/node_key/)
  })
})

/** 验证解除绑定契约。 */
describe('解绑定', () => {
  /** 验证可解除已存在的绑定记录。 */
  it('解掉一条已经有的', async () => {
    const { surface, drop } = setup({
      bindings: [point('anchorValues[0].value', 'src:A')],
    })

    const got = await run(surface, 'dashboard.remove_binding', {
      field_key: 'anchorValues[0].value',
    })

    expect(got.ok).toBe(true)
    expect(drop).toHaveBeenCalledWith('anchorValues[0].value')
  })

  /** 验证解除不存在的绑定时抛出异常。 */
  it('本来就没绑的那一条不许静默成功', async () => {
    const { surface, drop } = setup()

    await expect(
      surface.run(
        call('dashboard.remove_binding', {
          field_key: 'anchorValues[0].value',
        }),
      ),
    ).rejects.toThrow(/没有/)
    expect(drop).not.toHaveBeenCalled()
  })
})

/** 验证按字段名复制绑定的匹配与演练契约。 */
describe('照抄绑定', () => {
  /** 验证跨实体复制绑定时按字段名而非行号匹配。 */
  it('两块牌之间按字段名对，行号差多少都不影响', async () => {
    const { surface, writeMany } = setup({
      bindings: [point('panelValues[0].value', 'src:K1_TT01')],
    })

    const plan = await run(surface, 'dashboard.copy_bindings', {
      from_entity_id: 'p1',
      to_entity_id: 'p2',
    })

    expect(plan.copied).toEqual([
      {
        from_field_key: 'panelValues[0].value',
        to_field_key: 'panelValues[2].value',
        source_kind: 'opcua',
        node_key: 'src:K1_TT01',
        matched_by: 'by_label',
        is_overwrite: false,
      },
    ])
    expect(writeMany).toHaveBeenCalledWith([
      expect.objectContaining({
        fieldKey: 'panelValues[2].value',
        nodeKey: 'src:K1_TT01',
      }),
    ])
  })

  /** 验证无法匹配字段名的绑定项进入跳过列表。 */
  it('对不上名字的行进 skipped，绝不退回按行号硬抄', async () => {
    const { surface, writeMany } = setup({
      bindings: [point('panelValues[1].value', 'src:K1_FT01')],
    })

    const plan = await run(surface, 'dashboard.copy_bindings', {
      from_entity_id: 'p1',
      to_entity_id: 'p2',
    })

    expect(plan.copied).toEqual([])
    expect(plan.skipped).toEqual([
      {
        from_field_key: 'panelValues[1].value',
        reason: '目标中未找到同名数据行。',
      },
    ])
    expect(writeMany).not.toHaveBeenCalled()
  })

  /** 验证演练模式仅返回计划而不写入绑定。 */
  it('只看不动手时一条都不写', async () => {
    const { surface, writeMany } = setup({
      bindings: [point('panelValues[0].value', 'src:K1_TT01')],
    })

    const plan = await run(surface, 'dashboard.copy_bindings', {
      from_entity_id: 'p1',
      to_entity_id: 'p2',
      dry_run: true,
    })

    expect(plan.is_dry_run).toBe(true)
    expect((plan.copied as unknown[]).length).toBe(1)
    expect(writeMany).not.toHaveBeenCalled()
  })

  /** 验证目标实体不存在时抛出异常。 */
  it('认不出的实体一律抛，不交一份空计划', async () => {
    const { surface } = setup()

    await expect(
      surface.run(
        call('dashboard.copy_bindings', {
          from_entity_id: 'p1',
          to_entity_id: '不存在的',
        }),
      ),
    ).rejects.toThrow(/没有可绑的行/)
  })
})

/** 验证读取实时值状态与节点校验契约。 */
describe('读实时读数', () => {
  /** 验证已到达的实时值返回数值与有效状态。 */
  it('走的是视口那一份快照缓存，取到什么报什么', async () => {
    const { surface } = setup({
      bindings: [point('anchorValues[0].value', 'src:A')],
      samples: {
        'src:A': { state: 'ok', value: 42, timestampMs: 7, quality: 'good' },
      },
    })

    const report = await run(surface, 'dashboard.read_values')

    const items = report.items as Record<string, unknown>[]
    expect(items[0]).toMatchObject({
      field_key: 'anchorValues[0].value',
      entity: '1号机组出口',
      value: 42,
      status: 'has_value',
    })
  })

  /** 验证已绑定但尚未收到数据的测点状态为等待中。 */
  it('订上了还没来第一帧是 waiting，不是取不到', async () => {
    const { surface } = setup({
      bindings: [point('anchorValues[0].value', 'src:A')],
    })

    const report = await run(surface, 'dashboard.read_values')

    const items = report.items as Record<string, unknown>[]
    expect(items[0]?.status).toBe('waiting')
  })

  /** 验证拒绝读取非当前节点的实时值。 */
  it('别的节点一律拒，不拿本段的读数冒充', async () => {
    const { surface } = setup()

    await expect(
      surface.run(call('dashboard.read_values', { node_id: 'n2' })),
    ).rejects.toThrow(/n2/)
  })
})

/** 验证保存结果与失败异常传播契约。 */
describe('落库', () => {
  /** 验证保存成功返回最新版本标识。 */
  it('保存成功回落库后的行版本', async () => {
    const { surface, save } = setup()

    const got = await run(surface, 'dashboard.save')

    expect(save).toHaveBeenCalledTimes(1)
    expect(got).toMatchObject({ ok: true, saved_version: 7 })
  })

  /** 验证保存失败时抛出异常并保留原始错误消息。 */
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

/** 验证视口截图返回值与异常传递契约。 */
describe('截视口', () => {
  /** 验证截图工具以视口容器为根并返回图像数据链接。 */
  it('以视口宿主为根截图，交出去的是裸的 dataUrl 串', async () => {
    captureCanvas.mockResolvedValue('data:image/png;base64,iVBORw0KGgo=')
    const { surface, stageEl } = setup()

    const got = await surface.run(call('dashboard.capture', {}))

    expect(got).toBe('data:image/png;base64,iVBORw0KGgo=')
    expect(captureCanvas).toHaveBeenCalledWith(stageEl)
  })

  /** 验证截图失败时直接抛出异常。 */
  it('截不到时如实抛，不给一张空图', async () => {
    captureCanvas.mockRejectedValue(new Error('画布尚未就绪，无法生成截图。'))
    const { surface } = setup()

    await expect(surface.run(call('dashboard.capture', {}))).rejects.toThrow(
      /无法生成截图/,
    )
  })
})

/** 验证未知工具调用拒绝契约。 */
describe('认不出的工具', () => {
  /** 验证调用未注册工具时抛出异常。 */
  it('一律抛，不静默成功', async () => {
    const { surface } = setup()

    await expect(surface.run(call('dashboard.set_config', {}))).rejects.toThrow(
      /没有实现/,
    )
  })
})

/** 验证实体列表与文件夹列表的分页契约。 */
describe('工具按需分页', () => {
  /** 验证根目录实体筛选支持连续翻页并正确终止。 */
  it.each(['', null, undefined])(
    '根目录筛选 %s 可连续翻页',
    async (folderId) => {
      const { surface } = setup({
        config: normalizeTwinConfig({
          parts: Array.from({ length: 25 }, (_, index) => ({
            id: `p${String(index)}`,
            name: `设备${String(index)}`,
          })),
        }),
      })
      const first = await run(surface, 'twin.list_entities', {
        section: 'parts',
        folder_id: folderId,
      })
      expect(first.items).toHaveLength(20)
      expect(first.next_page).toBe(2)
      const second = await run(surface, 'twin.list_entities', {
        section: 'parts',
        folder_id: folderId,
        page: first.next_page,
      })
      expect(second.items).toMatchObject([
        { id: 'p20' },
        { id: 'p21' },
        { id: 'p22' },
        { id: 'p23' },
        { id: 'p24' },
      ])
      expect(second.has_more).toBe(false)
      expect(second.next_page).toBeNull()
    },
  )

  /** 验证文件夹列表支持按分类和关键词过滤并分页。 */
  it('文件夹按分类和关键词过滤后分页', async () => {
    const { surface } = setup()
    const listed = await run(surface, 'twin.list_folders', {
      section: 'parts',
      keyword: '设备',
      limit: 1,
      page: 2,
    })
    expect(listed.folders).toMatchObject([{ folder_id: 'spares' }])
    expect(listed.total).toBe(2)
    expect(listed.has_more).toBe(false)
  })
})

/** 验证快照声明单选模式且选区列表仅表示当前选中项。 */
it('快照声明单选能力且不把选择状态当作批量操作范围', async () => {
  const { surface } = setup({ selection: { kind: 'parts', id: 'part-1' } })
  const shot = await run(surface, 'dashboard.read_canvas')
  expect(shot.selection_mode).toBe('single')
  expect(shot.selected_ids).toEqual(['part-1'])
})

/** 验证按名称跨页检索并逐个修改多个实体的完整流程。 */
it('按名称跨页收集多个目标后逐个改名，不依赖界面多选且不遗漏', async () => {
  const { surface } = setup({
    selection: { kind: 'parts', id: 'other' },
    config: normalizeTwinConfig({
      parts: [
        ...Array.from({ length: 25 }, (_, index) => ({
          id: `pump-${String(index)}`,
          name: `循环泵${String(index)}`,
        })),
        { id: 'other', name: '进水阀' },
      ],
    }),
  })
  const first = await run(surface, 'twin.list_entities', {
    section: 'parts',
    keyword: '循环泵',
  })
  const last = await run(surface, 'twin.list_entities', {
    section: 'parts',
    keyword: '循环泵',
    page: first.next_page,
  })
  const ids = [...targetIds(first.items), ...targetIds(last.items)]
  expect(ids).toHaveLength(25)
  expect(new Set(ids).size).toBe(25)
  expect(last.has_more).toBe(false)
  for (const id of ids) {
    const detail = await run(surface, 'twin.read_entity', {
      section: 'parts',
      id,
    })
    expect(detail.id).toBe(id)
    await run(surface, 'twin.patch_config', {
      section: 'parts',
      id,
      patch: { name: `已处理-${id}` },
    })
  }
  const changed = await run(surface, 'twin.list_entities', {
    section: 'parts',
    keyword: '已处理',
  })
  expect(changed.total).toBe(25)
  const untouched = await run(surface, 'twin.read_entity', {
    section: 'parts',
    id: 'other',
  })
  expect(untouched.config).toMatchObject({ name: '进水阀' })
  const shot = await run(surface, 'dashboard.read_canvas')
  expect(shot.selected_ids).toEqual(['other'])
})

/** 验证能量流多子槽绑定的读写、读值与复制契约。 */
describe('能量流多子槽绑定', () => {
  /** 构造包含两条能量流的测试配置。 */
  function flowConfig(): TwinConfig {
    return normalizeTwinConfig({
      flows: [
        { id: 'f1', name: '1号冷媒流' },
        { id: 'f2', name: '2号冷媒流' },
      ],
    })
  }

  /** 验证能量流激活状态与强度子槽完整支持绑定读写、读值与复制。 */
  it('读绑定、写绑定、读实时值与照抄绑定均完整支持 flowValues.active 子槽', async () => {
    const { surface, write, writeMany } = setup({
      config: flowConfig(),
      samples: {
        'src:F1_INT': {
          state: 'ok',
          value: 0.8,
          timestampMs: 10,
          quality: 'good',
        },
        'src:F1_ON': {
          state: 'ok',
          value: true,
          timestampMs: 10,
          quality: 'good',
        },
      },
    })

    const initial = await run(surface, 'dashboard.read_bindings', {
      slot_key: 'flowValues',
    })
    const slots = initial.slots as {
      key: string
      row_count: number
      rows: { field_key: string; entity_id: string }[]
    }[]
    expect(slots[0]?.row_count).toBe(2)
    expect(slots[0]?.rows.map((row) => row.field_key)).toEqual([
      'flowValues[0].intensity',
      'flowValues[0].active',
      'flowValues[1].intensity',
      'flowValues[1].active',
    ])

    const written = await run(surface, 'dashboard.write_binding', {
      field_key: 'flowValues[0].active',
      node_key: 'src:F1_ON',
    })
    expect(written).toMatchObject({
      ok: true,
      field_key: 'flowValues[0].active',
      entity: '1号冷媒流',
      source_kind: 'opcua',
    })
    expect(write).toHaveBeenCalledWith(
      expect.objectContaining({
        fieldKey: 'flowValues[0].active',
        nodeKey: 'src:F1_ON',
      }),
    )

    await run(surface, 'dashboard.write_binding', {
      field_key: 'flowValues[0].intensity',
      node_key: 'src:F1_INT',
    })

    const values = await run(surface, 'dashboard.read_values', {
      slot_key: 'flowValues',
      entity_id: 'f1',
    })
    const items = values.items as {
      field_key: string
      value: unknown
      status: string
    }[]
    expect(items).toEqual([
      expect.objectContaining({
        field_key: 'flowValues[0].intensity',
        value: 0.8,
        status: 'has_value',
      }),
      expect.objectContaining({
        field_key: 'flowValues[0].active',
        value: true,
        status: 'has_value',
      }),
    ])

    const plan = await run(surface, 'dashboard.copy_bindings', {
      from_entity_id: 'f1',
      to_entity_id: 'f2',
    })
    expect(plan.skipped).toEqual([])
    expect(plan.copied).toEqual([
      expect.objectContaining({
        from_field_key: 'flowValues[0].intensity',
        to_field_key: 'flowValues[1].intensity',
        node_key: 'src:F1_INT',
      }),
      expect.objectContaining({
        from_field_key: 'flowValues[0].active',
        to_field_key: 'flowValues[1].active',
        node_key: 'src:F1_ON',
      }),
    ])
    expect(writeMany).toHaveBeenCalledTimes(1)
  })
})

/**
 * 从工具返回的名片数组中提取真实实体标识列表。
 * @param items 工具返回的名片数组
 */
function targetIds(items: unknown): string[] {
  if (!Array.isArray(items)) throw new Error('缺少工具名片数组')
  return items.map((item: unknown) => {
    if (
      typeof item !== 'object' ||
      item === null ||
      !('id' in item) ||
      typeof item.id !== 'string'
    )
      throw new Error('工具名片缺少真实 id')
    return item.id
  })
}
