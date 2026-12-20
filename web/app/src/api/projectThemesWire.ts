/** @fileoverview 项目自定义主题线上数据结构及其到前端载荷的转换函数。 */
import type { ProjectThemeMode, ProjectThemePayload } from '@dt/contracts'
import { PROJECT_THEME_MODES } from '@dt/contracts'

import { TransportError } from './client'
import { isRecord } from './dashboardWire'

/** 项目自定义主题的线上数据结构。 */
export interface ProjectThemeWire {
  id: string
  name: string
  mode: string
  tokens: unknown
}

/**
 * 校验并窄化主题明暗档取值，无法识别时抛出错误。
 * @param raw 线上的明暗档取值
 */
function toThemeMode(raw: unknown): ProjectThemeMode {
  const found = PROJECT_THEME_MODES.find((mode) => mode === raw)
  if (found === undefined) {
    throw new TransportError(0, `未知的主题明暗档：${String(raw)}`)
  }
  return found
}

/**
 * 将线上项目主题数据转换为前端载荷。
 * @param wire 线上的主题数据
 */
export function toProjectTheme(wire: ProjectThemeWire): ProjectThemePayload {
  return {
    id: wire.id,
    name: wire.name,
    mode: toThemeMode(wire.mode),
    tokens: isRecord(wire.tokens) ? wire.tokens : {},
  }
}
