/**
 * @fileoverview 能源源与末端节点的子类变体定义及挂载工具。
 */
import { TWIN_2D_PALETTE } from './palette'
import { TWIN_2D_SOURCE_STYLES } from './nodesSource'
import { TWIN_2D_TERMINAL_STYLES } from './nodesTerminal'
import type { Twin2dSpriteId } from '../kinds'
import type { Twin2dNodeStyle, Twin2dVariant } from '../types'
import type { Twin2dRootPatch } from '../typesPrim'

export const TWIN_2D_SUBTYPE_TAG_KEY = 'subtype' // 节点子类标签键名

/** 节点子类定义。 */
export interface Twin2dSubtypeDef {
  /** 子类标签值及变体标识后缀。 */
  id: string
  label: string
  sprite: Twin2dSpriteId
  /** 覆盖强调色，为空时保留原样式强调色。 */
  accent: string | null
}

// 预置能源源子类定义表
export const TWIN_2D_SOURCE_SUBTYPE_DEFS = [
  {
    id: 'waste-heat',
    label: '余热回收',
    sprite: 'ico-src-waste-heat',
    accent: TWIN_2D_PALETTE.wasteHeat,
  },
  {
    id: 'solar',
    label: '太阳能',
    sprite: 'ico-src-solar',
    accent: TWIN_2D_PALETTE.solar,
  },
  {
    id: 'air-energy',
    label: '空气能',
    sprite: 'ico-src-air-source',
    accent: TWIN_2D_PALETTE.airEnergy,
  },
  {
    id: 'steam',
    label: '蒸汽锅炉',
    sprite: 'ico-src-steam',
    accent: TWIN_2D_PALETTE.steam,
  },
] as const satisfies readonly Twin2dSubtypeDef[]

/** 预置能源源子类标识联合类型。 */
export type Twin2dSourceSubtypeId =
  (typeof TWIN_2D_SOURCE_SUBTYPE_DEFS)[number]['id']

// 预置末端节点子类定义表
export const TWIN_2D_TERMINAL_SUBTYPE_DEFS = [
  { id: 'shower', label: '洗浴', sprite: 'ico-term-shower', accent: null },
  { id: 'hvac', label: '空调', sprite: 'ico-term-ac', accent: null },
  { id: 'heating', label: '采暖', sprite: 'ico-term-radiator', accent: null },
] as const satisfies readonly Twin2dSubtypeDef[]

/** 预置末端节点子类标识联合类型。 */
export type Twin2dTerminalSubtypeId =
  (typeof TWIN_2D_TERMINAL_SUBTYPE_DEFS)[number]['id']

export const TWIN_2D_SOURCE_GLYPH_PRIM_ID = 'glyph' // 能源源图标图元标识
export const TWIN_2D_TERMINAL_GLYPH_PRIM_ID = 'glyph' // 末端节点图标图元标识

/**
 * 根据子类定义构建标签条件变体，按需覆盖图标与强调色。
 * @param def 子类定义
 * @param glyphPrimId 目标图标图元标识
 */
export function twin2dSubtypeVariant(
  def: Twin2dSubtypeDef,
  glyphPrimId: string,
): Twin2dVariant {
  const rootPatch: Twin2dRootPatch =
    def.accent === null ? {} : { accent: def.accent }
  return {
    id: `subtype-${def.id}`,
    when: { kind: 'tag', key: TWIN_2D_SUBTYPE_TAG_KEY, in: [def.id] },
    patch: { [glyphPrimId]: { src: { kind: 'sprite', id: def.sprite } } },
    rootPatch,
  }
}

/**
 * 为节点样式前置挂载一组子类变体。
 * @param style 目标节点样式
 * @param defs 子类定义列表
 * @param glyphPrimId 目标图标图元标识
 */
export function twin2dWithSubtypes(
  style: Twin2dNodeStyle,
  defs: readonly Twin2dSubtypeDef[],
  glyphPrimId: string,
): Twin2dNodeStyle {
  const added = defs.map((def) => twin2dSubtypeVariant(def, glyphPrimId))
  return { ...style, variants: [...added, ...style.variants] }
}

// 挂载子类变体后的能源源预置样式列表
export const TWIN_2D_SUBTYPED_SOURCE_STYLES: readonly Twin2dNodeStyle[] =
  TWIN_2D_SOURCE_STYLES.map((style) =>
    twin2dWithSubtypes(
      style,
      TWIN_2D_SOURCE_SUBTYPE_DEFS,
      TWIN_2D_SOURCE_GLYPH_PRIM_ID,
    ),
  )

// 挂载子类变体后的末端预置样式列表
export const TWIN_2D_SUBTYPED_TERMINAL_STYLES: readonly Twin2dNodeStyle[] =
  TWIN_2D_TERMINAL_STYLES.map((style) =>
    twin2dWithSubtypes(
      style,
      TWIN_2D_TERMINAL_SUBTYPE_DEFS,
      TWIN_2D_TERMINAL_GLYPH_PRIM_ID,
    ),
  )
