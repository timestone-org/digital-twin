/** @fileoverview 2D 孪生图诊断的严重度分级、问题代码枚举与诊断条目类型定义。 */

// 诊断严重度取值域
export const TWIN_2D_ISSUE_LEVELS = ['error', 'warn'] as const
/** 诊断严重度级别。 */
export type Twin2dIssueLevel = (typeof TWIN_2D_ISSUE_LEVELS)[number]

// 全部诊断问题代码集合
export const TWIN_2D_ISSUE_CODES = [
  'dangling-style',
  'dangling-port',
  'dangling-slot',
  'dangling-prim',
  'dangling-variant-prim',
  'dangling-gradient',
  'dangling-icon-name',
  'dangling-sprite',
  'waypoint-out-of-canvas',
  'node-out-of-canvas',
  'prim-too-deep',
  'dropped-node',
  'dropped-edge',
  'dropped-mark',
  'dropped-prim',
  'dropped-slot',
  'dropped-port',
  'dropped-variant',
] as const
/** 诊断问题代码联合类型。 */
export type Twin2dIssueCode = (typeof TWIN_2D_ISSUE_CODES)[number]

/** 单条诊断记录，描述问题级别、代码、提示信息与字段路径。 */
export interface Twin2dIssue {
  level: Twin2dIssueLevel
  code: Twin2dIssueCode
  message: string
  at: string
}
