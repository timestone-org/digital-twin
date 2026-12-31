/**
 * @fileoverview 2D 孪生模块的配置键、绑定槽声明、字段键构造工具与通用数值边界默认值。
 */
import type { BindingSpec } from '@dt/contracts'

export const TWIN_2D_CONFIG_KEY = 'twin2d' // 节点配置中 2D 孪生文档的键名
export const TWIN_2D_CONFIG_VERSION = 1 // 2D 孪生文档格式版本号

export const TWIN_2D_NODE_BINDING_KEY = 'nodeValues' // 节点读数数组绑定槽键
export const TWIN_2D_STATUS_BINDING_KEY = 'nodeStatus' // 节点状态数组绑定槽键
export const TWIN_2D_EDGE_BINDING_KEY = 'edgeValues' // 连线读数数组绑定槽键

export const TWIN_2D_NODE_ROW_SLOTS = ['value'] as const // 节点读数行子槽列表
/** 节点读数行子槽名称类型。 */
export type Twin2dNodeRowSlot = (typeof TWIN_2D_NODE_ROW_SLOTS)[number]

export const TWIN_2D_STATUS_ROW_SLOTS = ['status'] as const // 节点状态行子槽列表
/** 节点状态行子槽名称类型。 */
export type Twin2dStatusRowSlot = (typeof TWIN_2D_STATUS_ROW_SLOTS)[number]

// 连线读数行子槽列表
export const TWIN_2D_EDGE_ROW_SLOTS = ['active', 'direction', 'value'] as const
/** 连线读数行子槽名称类型。 */
export type Twin2dEdgeRowSlot = (typeof TWIN_2D_EDGE_ROW_SLOTS)[number]

/** 任意数组绑定行子槽名称联合类型。 */
export type Twin2dRowSlot =
  Twin2dNodeRowSlot | Twin2dStatusRowSlot | Twin2dEdgeRowSlot

/**
 * 构造数组绑定行的字段键。
 * @param slotKey 数组绑定槽键
 * @param index 绑定行序号
 * @param sub 行内子槽名称
 */
export function arrayRowFieldKey(
  slotKey: string,
  index: number,
  sub: Twin2dRowSlot,
): string {
  return `${slotKey}[${index}].${sub}`
}

/**
 * 构造节点读数行的字段键。
 * @param index 节点读数行序号
 */
export function nodeRowFieldKey(index: number): string {
  return arrayRowFieldKey(TWIN_2D_NODE_BINDING_KEY, index, 'value')
}

/**
 * 构造节点状态行的字段键。
 * @param index 节点行序号
 */
export function statusRowFieldKey(index: number): string {
  return arrayRowFieldKey(TWIN_2D_STATUS_BINDING_KEY, index, 'status')
}

/**
 * 构造连线读数行指定子槽的字段键。
 * @param index 连线行序号
 * @param sub 行内子槽名称
 */
export function edgeRowFieldKey(index: number, sub: Twin2dEdgeRowSlot): string {
  return arrayRowFieldKey(TWIN_2D_EDGE_BINDING_KEY, index, sub)
}

// 2D 孪生视图模块声明的数组绑定槽定义
export const TWIN_2D_VIEW_BINDINGS: readonly BindingSpec[] = [
  {
    key: TWIN_2D_NODE_BINDING_KEY,
    label: '节点读数',
    dataType: 'number',
    isArray: true,
    isEntityPinned: true,
    arrayFields: [{ key: 'value', label: '数值', dataType: 'number' }],
  },
  {
    key: TWIN_2D_STATUS_BINDING_KEY,
    label: '节点状态',
    dataType: 'number',
    isArray: true,
    isEntityPinned: true,
    arrayFields: [{ key: 'status', label: '状态', dataType: 'number' }],
  },
  {
    key: TWIN_2D_EDGE_BINDING_KEY,
    label: '连线读数',
    dataType: 'number',
    isArray: true,
    isEntityPinned: true,
    arrayFields: [
      { key: 'active', label: '有流 / 通电', dataType: 'boolean' },
      { key: 'direction', label: '流向（负数 = 反向）', dataType: 'number' },
      { key: 'value', label: '标签读数', dataType: 'number' },
    ],
  },
]

export const TWIN_2D_MAX_PRIM_DEPTH = 6 // 图元树最大嵌套深度
export const TWIN_2D_MAX_EXPR_DEPTH = 3 // 派生槽算式最大嵌套深度

export const TWIN_2D_MIN_CANVAS_SIZE = 200 // 画布边长最小值
export const TWIN_2D_MAX_CANVAS_SIZE = 20000 // 画布边长最大值
export const TWIN_2D_DEFAULT_CANVAS_WIDTH = 1280 // 新建画布默认宽度
export const TWIN_2D_DEFAULT_CANVAS_HEIGHT = 720 // 新建画布默认高度

export const TWIN_2D_MIN_GRID = 2 // 网格步长最小值
export const TWIN_2D_MAX_GRID = 200 // 网格步长最大值
export const TWIN_2D_DEFAULT_GRID = 20 // 新建画布默认网格步长

export const TWIN_2D_DEFAULT_PATTERN_GAP = 26 // 默认底纹间距
export const TWIN_2D_DEFAULT_PATTERN_WIDTH = 1 // 默认底纹线宽

export const TWIN_2D_MAX_TAG_LENGTH = 64 // 节点标签键值最大长度

export const TWIN_2D_DEFAULT_PLACEHOLDER = '—' // 槽位默认占位符

export const TWIN_2D_DEFAULT_CORNER_RADIUS = 8 // 圆角折线默认拐角半径

export const TWIN_2D_MIN_FIT_PADDING = 0 // 舞台留白百分比最小值
export const TWIN_2D_MAX_FIT_PADDING = 20 // 舞台留白百分比最大值
export const TWIN_2D_DEFAULT_FIT_PADDING = 4 // 舞台留白百分比默认值

export const TWIN_2D_MIN_FLOW_SPEED = 0.5 // 流动动画速度倍率最小值
export const TWIN_2D_MAX_FLOW_SPEED = 5 // 流动动画速度倍率最大值
export const TWIN_2D_DEFAULT_FLOW_SPEED = 1 // 流动动画速度倍率默认值
