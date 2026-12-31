/** @fileoverview 项目自定义主题可编辑配色字段定义及主题草稿与令牌对象之间的转换。 */
import type { DtSelectOption } from '@dt/contracts'
import { DEFAULT_THEME_ID, getTheme } from '@dt/tokens'

/** 可编辑的主题颜色字段定义。 */
export interface ThemeColorField {
  /** 主题令牌路径。 */
  path: string
  label: string
  fallback: string
}

// 主题明暗模式选项
export const MODE_OPTIONS: readonly DtSelectOption[] = [
  { value: 'dark', label: '深色' },
  { value: 'light', label: '浅色' },
]

const DEFAULT_TOKENS = getTheme(DEFAULT_THEME_ID).tokens // 内置默认主题令牌

// 可编辑的核心主题颜色字段列表
export const THEME_COLOR_FIELDS: readonly ThemeColorField[] = [
  {
    path: 'accent.primary',
    label: '主色',
    fallback: DEFAULT_TOKENS.accent.primary,
  },
  {
    path: 'accent.secondary',
    label: '辅助色',
    fallback: DEFAULT_TOKENS.accent.secondary,
  },
  {
    path: 'surface.base',
    label: '背景',
    fallback: DEFAULT_TOKENS.surface.base,
  },
  {
    path: 'text.primary',
    label: '主文字',
    fallback: DEFAULT_TOKENS.text.primary,
  },
  {
    path: 'state.success',
    label: '正常',
    fallback: DEFAULT_TOKENS.state.success,
  },
  {
    path: 'state.warning',
    label: '警告',
    fallback: DEFAULT_TOKENS.state.warning,
  },
  {
    path: 'state.danger',
    label: '告警',
    fallback: DEFAULT_TOKENS.state.danger,
  },
]

/**
 * 判断值是否为普通对象。
 * @param value 待判断的值
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 按路径从主题令牌对象中读取字符串值；未命中时返回 undefined。
 * @param tokens 主题令牌对象
 * @param path 字段路径
 */
function readPath(
  tokens: Record<string, unknown> | undefined,
  path: string,
): string | undefined {
  const [group, key] = path.split('.')
  if (tokens === undefined || group === undefined || key === undefined) {
    return undefined
  }
  const bucket = tokens[group]
  if (!isRecord(bucket)) return undefined
  const value = bucket[key]
  return typeof value === 'string' ? value : undefined
}

/**
 * 将主题令牌转换为按字段路径索引的编辑草稿，缺失项使用默认值。
 * @param tokens 主题令牌对象
 */
export function readColors(
  tokens: Record<string, unknown> | undefined,
): Record<string, string> {
  const draft: Record<string, string> = {}
  for (const field of THEME_COLOR_FIELDS) {
    draft[field.path] = readPath(tokens, field.path) ?? field.fallback
  }
  return draft
}

/**
 * 将颜色编辑草稿转换为嵌套的主题令牌对象。
 * @param draft 颜色编辑草稿
 */
export function buildTokens(
  draft: Record<string, string>,
): Record<string, unknown> {
  const tokens: Record<string, Record<string, string>> = {}
  for (const field of THEME_COLOR_FIELDS) {
    const [group, key] = field.path.split('.')
    if (group === undefined || key === undefined) continue
    const bucket = tokens[group] ?? {}
    bucket[key] = draft[field.path] ?? field.fallback
    tokens[group] = bucket
  }
  return tokens
}

/**
 * 获取主题的主色值；未配置时返回默认主色。
 * @param tokens 主题令牌对象
 */
export function themeAccent(tokens: Record<string, unknown>): string {
  return readPath(tokens, 'accent.primary') ?? DEFAULT_TOKENS.accent.primary
}

/**
 * 从对象中读取指定键的字符串值；非字符串时返回空字符串。
 * @param blob 来源对象
 * @param key 字段名
 */
export function readText(blob: Record<string, unknown>, key: string): string {
  const value = blob[key]
  return typeof value === 'string' ? value : ''
}
