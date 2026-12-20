/** @fileoverview 项目自定义主题契约。 */

export const PROJECT_THEME_MODES = ['dark', 'light'] as const // 项目主题明暗模式

/** 项目主题明暗模式。 */
export type ProjectThemeMode = (typeof PROJECT_THEME_MODES)[number]

/** 项目自定义主题配置。 */
export interface ProjectThemePayload {
  id: string
  name: string
  /** 底色明暗模式，用于选择对应的对比度校验口径。 */
  mode: ProjectThemeMode
  /** 语义主题 token 取值映射。 */
  tokens: Record<string, unknown>
}
