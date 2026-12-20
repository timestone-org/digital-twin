/**
 * @fileoverview 节点样式预览的数据构造与缩略框等比缩放计算，
 * 供样式预览面板和新建向导复用。
 */
import {
  TWIN_2D_NODE_BINDING_KEY,
  centerBoxOf,
  normalizeNodes,
  normalizeTwin2dConfig,
  twin2dBindingRows,
  twin2dValues,
} from '@dt/twin2d'
import type {
  Twin2dConfig,
  Twin2dNode,
  Twin2dNodeSize,
  Twin2dNodeStyle,
  Twin2dSlot,
  Twin2dSlotRead,
  Twin2dSlotValues,
  Twin2dState,
  Twin2dStatus,
} from '@dt/twin2d'
import type { CSSProperties } from 'vue'

export const TWIN_2D_PREVIEW_NODE_ID = 'preview' // 预览临时节点 ID

export const TWIN_2D_PREVIEW_SAMPLE = 42 // 默认示例数值读数

const BOOLEAN_SAMPLE = 1 // 布尔槽位示例读数

// 交互态中文显示标签
export const TWIN_2D_PREVIEW_STATE_LABELS: Readonly<
  Record<Twin2dState, string>
> = {
  hover: '悬停',
  selected: '选中',
  alarm: '报警态',
  active: '活跃',
  flipped: '镜像',
}

// 节点状态中文显示标签
export const TWIN_2D_PREVIEW_STATUS_LABELS: Readonly<
  Record<Twin2dStatus, string>
> = {
  online: '在线',
  offline: '离线',
  warning: '告警',
  alarm: '报警',
}

/** 单帧样式预览选项。 */
export interface Twin2dPreviewOptions {
  /** 预览覆盖尺寸，为 null 时使用样式默认尺寸。 */
  size: Twin2dNodeSize | null
  /** 是否以镜像状态预览。 */
  flipped: boolean
  /** 数值槽位的默认示例读数，为 null 时不填充示例值。 */
  sample: number | null
  /** 按槽键单独指定的模拟值映射。 */
  slotOverrides?: Readonly<Record<string, unknown>>
}

/** 单帧预览输出数据。 */
export interface Twin2dPreviewShot {
  node: Twin2dNode
  /** 节点在画布坐标中的宽高。 */
  size: Twin2dNodeSize
  /** 当前预览节点的槽位值集合。 */
  slots: Twin2dSlotValues
  /** 按槽键读取槽位口径与读数的函数。 */
  readSlot: (key: string) => Twin2dSlotRead | null
}

/**
 * 计算槽位未单独覆盖时的默认示例读数。
 * @param slot 槽位定义
 * @param sample 默认示例数值
 */
export function defaultSlotSimValue(
  slot: Twin2dSlot | undefined,
  sample: number | null,
): unknown {
  if (sample === null || slot === undefined) return null
  const firstKey = Object.keys(slot.enumMap)[0]
  if (firstKey !== undefined) {
    const asNumber = Number(firstKey)
    return Number.isFinite(asNumber) ? asNumber : firstKey
  }
  return slot.dataType === 'boolean' ? BOOLEAN_SAMPLE : sample
}

/**
 * 计算结合单槽覆盖配置后的槽位模拟读数。
 * @param slot 槽位定义
 * @param sample 默认示例数值
 * @param overrides 按槽键覆盖值映射
 */
function sampleOf(
  slot: Twin2dSlot | undefined,
  sample: number | null,
  overrides?: Readonly<Record<string, unknown>>,
): unknown {
  if (slot === undefined) return null
  if (overrides !== undefined && Object.hasOwn(overrides, slot.key)) {
    return overrides[slot.key] ?? null
  }
  return defaultSlotSimValue(slot, sample)
}

/**
 * 构造临时预览节点的初始配置。
 * @param style 目标节点样式
 * @param options 预览选项
 */
function nodeSeed(
  style: Twin2dNodeStyle,
  options: Twin2dPreviewOptions,
): Record<string, unknown> {
  return {
    id: TWIN_2D_PREVIEW_NODE_ID,
    styleId: style.id,
    w: options.size?.w ?? 0,
    h: options.size?.h ?? 0,
    flipX: options.flipped,
  }
}

/**
 * 构造预览节点绑定所需的模拟读数行列表。
 * @param config 临时预览配置
 * @param defs 槽键到槽位定义的映射
 * @param sample 默认示例数值
 * @param overrides 按槽键覆盖值映射
 */
function nodeValueRows(
  config: Twin2dConfig,
  defs: ReadonlyMap<string, Twin2dSlot>,
  sample: number | null,
  overrides?: Readonly<Record<string, unknown>>,
): unknown[] {
  const rows: unknown[] = []
  for (const row of twin2dBindingRows(config)) {
    if (row.slotKey !== TWIN_2D_NODE_BINDING_KEY) continue
    rows[row.index] = {
      value: sampleOf(defs.get(row.entitySlot), sample, overrides),
    }
  }
  return rows
}

/**
 * 生成指定样式与选项对应的预览数据列表。
 * @param style 目标节点样式
 * @param options 预览选项
 */
export function twin2dPreviewShots(
  style: Twin2dNodeStyle,
  options: Twin2dPreviewOptions,
): readonly Twin2dPreviewShot[] {
  const defs = new Map(style.slots.map((slot) => [slot.key, slot]))
  return normalizeNodes([nodeSeed(style, options)]).map((node) => {
    const config = normalizeTwin2dConfig({ styles: [style], nodes: [node] })
    const live = twin2dValues(config, {
      [TWIN_2D_NODE_BINDING_KEY]: nodeValueRows(
        config,
        defs,
        options.sample,
        options.slotOverrides,
      ),
    })
    const box = centerBoxOf(node, style.size)
    return {
      node,
      size: { w: box.w, h: box.h },
      slots: live.slots[TWIN_2D_PREVIEW_NODE_ID] ?? new Map<string, unknown>(),
      readSlot: (key: string) => live.readSlot(TWIN_2D_PREVIEW_NODE_ID, key),
    }
  })
}

/**
 * 计算节点在缩略预览框中居中且等比缩放的样式属性。
 * @param box 缩略框宽高
 * @param size 节点原始宽高
 * @param maxZoom 最大允许放大倍率
 */
export function twin2dPreviewFit(
  box: Twin2dNodeSize,
  size: Twin2dNodeSize,
  maxZoom: number,
): CSSProperties {
  const zoom = Math.min(box.w / size.w, box.h / size.h, maxZoom)
  return {
    width: `${size.w}px`,
    height: `${size.h}px`,
    transform: `translate(-50%, -50%) scale(${zoom})`,
  }
}
