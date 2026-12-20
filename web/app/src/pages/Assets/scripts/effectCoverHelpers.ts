/**
 * @fileoverview 特效插件 16:9 封面视觉解析：图片源分类、内置特效专属图元与分类兜底配置。
 */
import type { EffectPluginCategory } from '@dt/contracts'
import type { IconName } from '@dt/ui'

import { PLATFORM_BASE_URL } from '@/config/app'

/** 封面地址加载通道分类。 */
export type ThumbnailUrlKind = 'none' | 'public' | 'protected'

/** 内置特效专属封面视觉类型。 */
export type BuiltinCoverKind =
  'airflow' | 'thermal' | 'mechanics' | 'holo-floor' | 'xray'

/** 特效分类兜底封面的图标与强调色配置。 */
export interface CategoryCoverMeta {
  icon: IconName
  accentVar: string
  accentRgbVar: string
}

// 内置特效标识到专属封面视觉键的映射
const BUILTIN_COVER_BY_SLUG: Readonly<Record<string, BuiltinCoverKind>> = {
  'builtin.airflow': 'airflow',
  'builtin.thermal': 'thermal',
  'builtin.mechanics': 'mechanics',
  'builtin.holo-floor': 'holo-floor',
  'builtin.material-theme-xray': 'xray',
}

// 各特效分类的封面图标与配色配置
export const CATEGORY_COVER_META: Readonly<
  Record<EffectPluginCategory, CategoryCoverMeta>
> = {
  fluid: {
    icon: 'wind',
    accentVar: 'var(--accent-primary)',
    accentRgbVar: 'var(--accent-primary-rgb)',
  },
  thermal: {
    icon: 'sun',
    accentVar: 'var(--state-warning-on-surface)',
    accentRgbVar: 'var(--state-warning-rgb)',
  },
  mechanics: {
    icon: 'settings',
    accentVar: 'var(--accent-secondary)',
    accentRgbVar: 'var(--accent-secondary-rgb)',
  },
  environment: {
    icon: 'layout-grid',
    accentVar: 'var(--state-info-on-surface)',
    accentRgbVar: 'var(--state-info-rgb)',
  },
  indicator: {
    icon: 'activity',
    accentVar: 'var(--state-success-on-surface)',
    accentRgbVar: 'var(--state-success-rgb)',
  },
  material: {
    icon: 'scan-eye',
    accentVar: 'var(--accent-primary)',
    accentRgbVar: 'var(--accent-primary-rgb)',
  },
  composite: {
    icon: 'layers',
    accentVar: 'var(--accent-secondary)',
    accentRgbVar: 'var(--accent-secondary-rgb)',
  },
  custom: {
    icon: 'sparkles',
    accentVar: 'var(--state-info-on-surface)',
    accentRgbVar: 'var(--state-info-rgb)',
  },
}

/**
 * 判定封面地址的加载通道类型。
 * @param rawUrl 插件封面地址
 */
export function classifyThumbnailUrl(rawUrl: string): ThumbnailUrlKind {
  const url = rawUrl.trim()
  if (url === '') return 'none'
  const platformPrefix = PLATFORM_BASE_URL.replace(/\/+$/, '')
  if (
    url.startsWith('/api/') ||
    (platformPrefix !== '' &&
      url.startsWith(`${platformPrefix}/effect-plugins/`))
  ) {
    return 'protected'
  }
  if (
    url.startsWith('https://') ||
    url.startsWith('http://') ||
    url.startsWith('/oss/') ||
    url.startsWith('data:') ||
    url.startsWith('/')
  ) {
    return 'public'
  }
  return 'none'
}

/**
 * 按内置特效 slug 返回对应的专属封面视觉键；非内置返回 null。
 * @param slug 特效插件标识
 */
export function resolveBuiltinCoverKind(slug: string): BuiltinCoverKind | null {
  return BUILTIN_COVER_BY_SLUG[slug] ?? null
}
