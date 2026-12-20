/** @fileoverview 信息牌风格变体的中文显示名称与下拉选项。 */
import { TWIN_PANEL_VARIANTS, type TwinPanelVariant } from '@dt/twin-config'

// 风格变体中文标签映射
const VARIANT_LABELS: Readonly<Record<TwinPanelVariant, string>> = {
  card: '卡片',
  hud: '战术 HUD',
  glass: '玻璃',
  bracket: '角标',
  tag: '标牌',
  precision: '精密切角',
  forge: '熔铸导轨',
  matrix: '信号矩阵',
}

// 风格变体下拉选项列表
export const PANEL_VARIANT_OPTIONS = TWIN_PANEL_VARIANTS.map((value) => ({
  value,
  label: VARIANT_LABELS[value],
}))
