/** @fileoverview 汇总导出预置节点样式列表与按标识索引的查找表。 */
import { TWIN_2D_CIRCUIT_STYLES } from './circuit'
import { TWIN_2D_MISC_STYLES } from './nodesMisc'
import { TWIN_2D_VESSEL_STYLES } from './nodesVessel'
import { twin2dShipNodeStyle } from './scale'
import {
  TWIN_2D_SUBTYPED_SOURCE_STYLES,
  TWIN_2D_SUBTYPED_TERMINAL_STYLES,
} from './subtypes'
import type { Twin2dNodeStyle } from '../types'

// 经出厂缩放后的设备预置样式列表
const SCALED_DEVICE_STYLES: readonly Twin2dNodeStyle[] = [
  ...TWIN_2D_SUBTYPED_SOURCE_STYLES,
  ...TWIN_2D_VESSEL_STYLES,
  ...TWIN_2D_SUBTYPED_TERMINAL_STYLES,
  ...TWIN_2D_MISC_STYLES,
].map(twin2dShipNodeStyle)

// 全部预置节点样式有序清单
export const TWIN_2D_BUILTIN_NODE_STYLES: readonly Twin2dNodeStyle[] = [
  ...SCALED_DEVICE_STYLES,
  ...TWIN_2D_CIRCUIT_STYLES,
]

// 按标识索引的预置节点样式查找表
export const TWIN_2D_BUILTIN_NODE_STYLE_MAP: ReadonlyMap<
  string,
  Twin2dNodeStyle
> = new Map(
  TWIN_2D_BUILTIN_NODE_STYLES.map((style): [string, Twin2dNodeStyle] => [
    style.id,
    style,
  ]),
)
