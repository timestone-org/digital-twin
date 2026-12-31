/** @fileoverview 列表与表格模块的自动滚动公共配置字段与读取工具。 */
import type { ConfigField } from '@dt/contracts'

import { readBoolean, readNumber } from './config'

export const DEFAULT_SCROLL_SPEED = 3 // 每项经过视区的默认秒数

const MIN_SCROLL_SPEED = 1 // 允许的最小滚动秒数
const MAX_SCROLL_SPEED = 30 // 允许的最大滚动秒数

/**
 * 生成自动滚动开关与速度配置字段组。
 * @param defaultSpeed 速度默认值
 * @param group 属性面板分组标题，为空串时不分组
 */
export function scrollConfigFields(
  defaultSpeed = DEFAULT_SCROLL_SPEED,
  group = '滚动',
): ConfigField[] {
  const section = group === '' ? {} : { group }
  return [
    {
      key: 'autoScroll',
      label: '自动滚动',
      type: 'boolean',
      default: true,
      span: 'half',
      help: '内容溢出时自动缓慢向上滚动。关闭后可使用滚动条手动浏览。',
      ...section,
    },
    {
      key: 'scrollSpeed',
      label: '滚动速度（每项秒数）',
      type: 'range',
      default: defaultSpeed,
      min: MIN_SCROLL_SPEED,
      max: MAX_SCROLL_SPEED,
      step: 1,
      span: 'half',
      when: { key: 'autoScroll', in: [true] },
      help: '每个条目经过视区所需的秒数，越大越慢。',
      ...section,
    },
  ]
}

/** 模块自动滚动设置。 */
export interface ScrollSettings {
  autoScroll: boolean
  /** 每项经过视区的秒数，恒为正。 */
  scrollSpeed: number
}

/**
 * 从模块配置中读取自动滚动设置，非正速度回退至默认值。
 * @param config 模块配置对象
 * @param defaultSpeed 速度回退默认值
 */
export function readScrollSettings(
  config?: Record<string, unknown>,
  defaultSpeed = DEFAULT_SCROLL_SPEED,
): ScrollSettings {
  const speed = readNumber(config?.scrollSpeed, defaultSpeed)
  return {
    autoScroll: readBoolean(config?.autoScroll, true),
    scrollSpeed: speed > 0 ? speed : defaultSpeed,
  }
}
