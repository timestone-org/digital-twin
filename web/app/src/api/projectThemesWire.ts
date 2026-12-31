/** @fileoverview 项目自定义主题线上数据结构及其到前端载荷的转换函数。 */
import type { ProjectThemeMode, ProjectThemePayload } from '@dt/contracts'

/** 项目自定义主题的线上数据结构。 */
export interface ProjectThemeWire {
  id: string
  name: string
  mode: ProjectThemeMode
  tokens: Record<string, unknown>
}

/**
 * 将线上项目主题数据转换为前端载荷。
 * @param wire 线上的主题数据
 */
export function toProjectTheme(wire: ProjectThemeWire): ProjectThemePayload {
  return {
    id: wire.id,
    name: wire.name,
    mode: wire.mode,
    tokens: wire.tokens,
  }
}
