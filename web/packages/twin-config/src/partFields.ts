/** @fileoverview 部件详情字段的顺序摊平与信息牌形态转换。 */
import { ALWAYS_VISIBLE } from './normalizeRules'
import { DEFAULT_PANEL_STYLE } from './panelStyle'
import type { TwinPanel, TwinPanelField, TwinPart } from './types'

/** 摊平后的单个部件详情字段及其实时值索引键。 */
export interface FlatPartField {
  partId: string
  field: TwinPanelField
  /** 实时值索引键，格式为 `<部件 id>::<字段 key>`。 */
  valueKey: string
}

/**
 * 按文档顺序摊平所有部件的详情字段。
 * @param parts 归一化后的全部部件
 */
export function flattenPartFields(parts: readonly TwinPart[]): FlatPartField[] {
  return parts.flatMap((part) =>
    part.detail.fields.map((field) => ({
      partId: part.id,
      field,
      valueKey: `${part.id}::${field.key}`,
    })),
  )
}

const ORIGIN: [number, number, number] = [0, 0, 0] // 详情卡片固定原点坐标

/**
 * 将单个部件的详情配置转换为信息牌形态，便于复用卡片展示与编辑能力。
 * @param part 归一化后的部件
 * @param panels 可选的场景信息牌列表，用于继承外观样式
 */
export function detailPanelOf(
  part: TwinPart,
  panels: readonly TwinPanel[] = [],
): TwinPanel {
  const { detail } = part
  const source = panels.find((panel) => panel.id === detail.stylePanelId)?.style
  return {
    id: part.id,
    name: '',
    subtitle: '',
    footnote: '',
    anchorId: '',
    position: ORIGIN,
    offset: ORIGIN,
    rotation: ORIGIN,
    fields: detail.fields,
    billboard: 'face',
    style: {
      ...DEFAULT_PANEL_STYLE,
      variant: detail.variant,
      accent: detail.accent,
      columns: detail.columns,
      scan: false,
      corners: false,
      animate: false,
      ...source,
      orient: 'center',
      width: 0,
      height: 0,
      scale: 1,
      pulse: false,
    },
    visibility: ALWAYS_VISIBLE,
  }
}
