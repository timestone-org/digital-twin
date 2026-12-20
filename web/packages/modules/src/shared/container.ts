/** @fileoverview 容器模块的内容区布局与内边距几何计算。 */
import type { ModuleManifest } from '@dt/contracts'

import { readBoolean, readNumber, readRecord } from './config'

export const CONTAINER_CONFIG_KEY = '__container' // 容器内部布局配置键

export const SHOW_TITLE_CONFIG_KEY = 'showTitle' // 标题条开关配置键

export const TITLE_BAR_HEIGHT_PX = 28 // 标题条高度（px）

export const CONTAINER_PAD_DEFAULT_PX = 8 // 容器默认内边距（px）

/** 容器内部布局配置。 */
export interface ContainerLayout {
  /** 内容区四边内边距（px）。 */
  pad: number
}

/** 内容区相对容器矩形的内缩尺寸（px）。 */
export interface ContentInset {
  top: number
  right: number
  bottom: number
  left: number
}

/**
 * 读取容器内部布局配置，无效值回退至默认值。
 * @param raw 原始布局配置值
 */
export function readContainerLayout(raw: unknown): ContainerLayout {
  return { pad: readNumber(readRecord(raw).pad, CONTAINER_PAD_DEFAULT_PX) }
}

/**
 * 判断容器模块清单是否声明了标题条开关。
 * @param manifest 容器模块清单
 */
export function hasTitleBar(manifest: ModuleManifest | undefined): boolean {
  return (
    manifest?.configSchema.some(
      (field) => field.key === SHOW_TITLE_CONFIG_KEY,
    ) ?? false
  )
}

/**
 * 计算容器内容区相对外框的四边内缩尺寸。
 * @param config 容器节点配置
 * @param manifest 容器模块清单
 */
export function resolveContentInset(
  config: Record<string, unknown>,
  manifest: ModuleManifest | undefined,
): ContentInset {
  const { pad } = readContainerLayout(config[CONTAINER_CONFIG_KEY])
  const bar =
    hasTitleBar(manifest) && readBoolean(config[SHOW_TITLE_CONFIG_KEY])
      ? TITLE_BAR_HEIGHT_PX
      : 0
  return { top: pad + bar, right: pad, bottom: pad, left: pad }
}
