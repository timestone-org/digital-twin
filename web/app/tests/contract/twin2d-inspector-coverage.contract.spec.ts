/**
 * @fileoverview 校验 2D 孪生文档契约中的实体、样式与图元字段均在检查器中提供编辑入口。
 */
import {
  normalizeEdgeStyles,
  normalizeNodeStyles,
  normalizePrims,
  normalizeTwin2dConfig,
} from '@dt/twin2d'
import type { Twin2dPrimKind } from '@dt/twin2d'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// 2D 孪生检查器组件根目录
const INSPECTOR_DIR = join(
  process.cwd(),
  'app',
  'src',
  'pages',
  'Twin2dEditor',
  'components',
)

const MIN_FIELDS = 140 // 待检字段总数下限阈值

const MIN_READS = 5 // 默认字段读取次数下限阈值

// 全局免编辑字段及其原因
const NOT_EDITABLE: ReadonlyMap<string, string> = new Map([
  [
    'id',
    'id 是实体的身份：连线的两端、绑定行的行号、图元覆盖的键全按它对上，' +
      '手改一个等于把这些一起指到空处，而每一处都是静默失效',
  ],
])

// 图元类型免编辑字段及其原因
const PRIM_EXEMPT: ReadonlyMap<string, string> = new Map([
  [
    'kind',
    '换 kind 等于把渲染分支整条换掉，已经配好的那些格子一个都留不住；要换只能' +
      '删了重加。摆一个「换类型」下拉会让人以为原地换过去还留得住那些格子',
  ],
  [
    'children',
    '盒的子树在图元树上增删改（PrimTree + primOps）：那里要拦深度与成环，' +
      '在字段面里再开一个入口就是第二处判断，而漏掉的那一处会在存盘时静默截断',
  ],
])

/** 单类契约字段与检查器负责文件的映射描述。 */
interface Owner {
  /** 检查器源码中访问目标对象的变量名。 */
  root: string
  /** 归一化后的字段名列表。 */
  fields: readonly string[]
  /** 负责编辑该类字段的相对文件路径列表。 */
  files: readonly string[]
  /** 该类专有的免编辑字段映射。 */
  exempt?: ReadonlyMap<string, string>
  /** 字段访问次数下限覆盖值。 */
  minReads?: number
}

// 包含四类实体的样例配置
const SAMPLE = normalizeTwin2dConfig({
  nodes: [{ id: 'n' }],
  edges: [{ id: 'e', from: { nodeId: 'n' }, to: { nodeId: 'n' } }],
  marks: [{ id: 'm', kind: 'rect' }],
})

// 包含端口、槽位与变体的样例节点样式
const NODE_STYLE = normalizeNodeStyles([
  {
    id: 's',
    ports: [{ id: 'p' }],
    slots: [{ key: 'k' }],
    variants: [{ id: 'v', when: { kind: 'status', in: ['alarm'] } }],
  },
])[0]

const EDGE_STYLE = normalizeEdgeStyles([{ id: 'es' }])[0] // 样例连线样式

// 四类图元的样例列表
const PRIMS = normalizePrims(
  (
    ['box', 'vec', 'ico', 'txt'] as const satisfies readonly Twin2dPrimKind[]
  ).map((kind) => ({ id: kind, kind })),
  0,
)

/**
 * 返回样例条目的自有字段名列表。
 * @param row 样例条目对象
 * @param what 条目类别名称
 */
function keysOf(row: object | undefined, what: string): readonly string[] {
  if (row === undefined) throw new Error(`${what} 的样例没造出来`)
  return Object.keys(row)
}

/**
 * 返回指定种类图元的字段名列表。
 * @param kind 图元种类标识
 */
function primKeys(kind: Twin2dPrimKind): readonly string[] {
  return keysOf(
    PRIMS.find((prim) => prim.kind === kind),
    `${kind} 图元`,
  )
}

/**
 * 构造指定图元种类的检查器归属描述。
 * @param kind 图元种类标识
 * @param file 该种类对应的检查器相对路径
 */
function primOwner(kind: Twin2dPrimKind, file: string): Owner {
  return {
    root: 'modelValue',
    fields: primKeys(kind),
    files: [file, 'inspector/prim/PrimBaseFields.vue'],
    exempt: PRIM_EXEMPT,
  }
}

// 各类契约字段与对应检查器文件的映射表
const OWNERS: Readonly<Record<string, Owner>> = {
  画布: {
    root: 'canvas',
    fields: keysOf(SAMPLE.canvas, '画布'),
    files: ['inspector/CanvasInspector.vue'],
  },
  节点: {
    root: 'node',
    fields: keysOf(SAMPLE.nodes[0], '节点'),
    files: [
      'inspector/NodeInspector.vue',
      'inspector/NodeBadgeFields.vue',
      'inspector/NodeTagList.vue',
      'inspector/NodePortList.vue',
      'inspector/NodeSensorList.vue',
      'inspector/NodeLayerList.vue',
    ],
  },
  连线: {
    root: 'edge',
    fields: keysOf(SAMPLE.edges[0], '连线'),
    files: ['inspector/EdgeInspector.vue'],
  },
  标注: {
    root: 'mark',
    fields: keysOf(SAMPLE.marks[0], '标注'),
    files: ['inspector/MarkInspector.vue'],
  },
  节点样式: {
    root: 'nodeStyle',
    fields: keysOf(NODE_STYLE, '节点样式'),
    files: ['inspector/StyleInspector.vue', 'inspector/StylePane.vue'],
  },
  连线样式: {
    root: 'edgeStyle',
    fields: keysOf(EDGE_STYLE, '连线样式'),
    files: ['inspector/EdgeStyleInspector.vue'],
  },
  端口: {
    root: 'port',
    fields: keysOf(NODE_STYLE?.ports[0], '端口'),
    files: ['fields/PortList.vue'],
  },
  槽位: {
    root: 'slot',
    fields: keysOf(NODE_STYLE?.slots[0], '槽位'),
    files: ['fields/SlotList.vue'],
  },
  变体: {
    root: 'modelValue',
    fields: keysOf(NODE_STYLE?.variants[0], '变体'),
    files: ['inspector/VariantFields.vue'],
    minReads: 2,
  },
  盒图元: primOwner('box', 'inspector/prim/BoxFields.vue'),
  矢量图元: primOwner('vec', 'inspector/prim/VecFields.vue'),
  图标图元: primOwner('ico', 'inspector/prim/IcoFields.vue'),
  文本图元: primOwner('txt', 'inspector/prim/TxtFields.vue'),
}

/**
 * 移除源码文本中的块注释与行注释。
 * @param source 原始源码文本
 */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*/g, '')
}

/**
 * 拼接指定类别所有负责文件的去注释源码。
 * @param owner 字段类别归属描述
 */
function sourceOf(owner: Owner): string {
  return owner.files
    .map((rel) => stripComments(readFileSync(join(INSPECTOR_DIR, rel), 'utf8')))
    .join('\n')
}

// 各类别对应的去注释检查器源码映射
const SOURCES = new Map(
  Object.entries(OWNERS).map(([name, owner]) => [name, sourceOf(owner)]),
)

/**
 * 判断指定字段是否在负责检查器源码中以属性访问形式出现。
 * @param name 字段类别名称
 * @param owner 字段类别归属描述
 * @param field 待检查字段名
 */
function isEditable(name: string, owner: Owner, field: string): boolean {
  const source = SOURCES.get(name) ?? ''
  return new RegExp(`\\b${owner.root}\\.${field}\\b`).test(source)
}

/**
 * 判断字段是否位于全局或类别免编辑清单中。
 * @param owner 字段类别归属描述
 * @param field 待检查字段名
 */
function isExempt(owner: Owner, field: string): boolean {
  return NOT_EDITABLE.has(field) || owner.exempt?.has(field) === true
}

const ENTRIES = Object.entries(OWNERS) // 全部待检类别条目
const ALL_FIELDS = ENTRIES.flatMap(([, owner]) => owner.fields) // 全部待检字段名集合

/** 校验检查器对 2D 孪生契约字段的编辑覆盖情况。 */
describe('检查器覆盖了整份 2D 孪生契约', () => {
  /** 确认两类契约字段提取数量满足下限并包含基准字段。 */
  it('两组的字段都抽得出来，别让扫描器悄悄空转', () => {
    expect(ALL_FIELDS.length).toBeGreaterThan(MIN_FIELDS)
    expect(OWNERS.节点?.fields).toContain('badgeShape')
    expect(OWNERS.标注?.fields).toContain('nonScalingStroke')
    expect(OWNERS.节点样式?.fields).toContain('prims')
    expect(OWNERS.连线样式?.fields).toContain('startMarker')
    expect(OWNERS.端口?.fields).toContain('marker')
    expect(OWNERS.槽位?.fields).toContain('enumMap')
  })

  /** 校验每个检查器源码中对当前目标对象的访问次数满足下限。 */
  it.each(ENTRIES)('%s 的字段面读的是当前那一条', (name, owner) => {
    const reads = SOURCES.get(name)?.match(
      new RegExp(`\\b${owner.root}\\.\\w`, 'g'),
    )
    expect(reads?.length ?? 0).toBeGreaterThan(owner.minReads ?? MIN_READS)
  })

  /** 校验每个非豁免字段均在对应检查器源码中提供编辑访问。 */
  it.each(ENTRIES)('%s 的每个字段都能改', (name, owner) => {
    const missing = owner.fields.filter(
      (field) => !isExempt(owner, field) && !isEditable(name, owner, field),
    )

    expect(missing).toEqual([])
  })

  /** 校验全局豁免清单中的字段仍存在于契约中。 */
  it('全局豁免里的字段都还在契约里', () => {
    const known = new Set(ALL_FIELDS)
    const stale = [...NOT_EDITABLE.keys()].filter((field) => !known.has(field))

    expect(stale).toEqual([])
  })

  /** 校验图元豁免清单中的字段仍存在于图元契约中。 */
  it('图元豁免里的字段都还在图元契约里', () => {
    const known = new Set(primKeys('box'))
    const stale = [...PRIM_EXEMPT.keys()].filter((field) => !known.has(field))

    expect(stale).toEqual([])
  })

  /** 校验所有免编辑字段均填写了充分的豁免理由。 */
  it('每条豁免都写了理由', () => {
    for (const [field, reason] of [...NOT_EDITABLE, ...PRIM_EXEMPT]) {
      expect(reason.length, `${field} 的豁免没写理由`).toBeGreaterThan(20)
    }
  })
})
