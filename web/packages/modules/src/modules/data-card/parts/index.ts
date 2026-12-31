/**
 * @fileoverview 数据卡片内置部件清单与注册入口。
 */
import { registerCardPart } from '../../../cardParts/registry'
import type { CardPartDefinition } from '../../../cardParts/types'

import badge from './badge'
import divider from './divider'
import extra from './extra'
import icon from './icon'
import label from './label'
import meter from './meter'
import tag from './tag'
import value from './value'

// 内置卡片部件清单（按菜单展示顺序排列）
export const BUILTIN_CARD_PARTS: readonly CardPartDefinition[] = [
  label,
  icon,
  tag,
  badge,
  value,
  extra,
  meter,
  divider,
]

/** 注册全部内置卡片部件。 */
export function registerBuiltinCardParts(): void {
  for (const part of BUILTIN_CARD_PARTS) registerCardPart(part)
}
