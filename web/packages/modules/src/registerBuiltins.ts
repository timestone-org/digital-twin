/// <reference types="vite/client" />
/** @fileoverview 自动发现并注册全部内置模块及数据卡片内置部件。 */
import type { ModuleManifest } from '@dt/contracts'

import { registerBuiltinCardParts } from './modules/data-card/parts'
import { registerModule } from './registry'

/** 内置模块清单文件导出形状。 */
interface ManifestModule {
  default?: ModuleManifest
}

// 内置模块清单模块映射表
const BUILTINS = import.meta.glob<ManifestModule>('./modules/*/manifest.ts', {
  eager: true,
})

/**
 * 按路径顺序注册全部内置模块与内置卡片部件。
 * @param source 待注册模块清单映射，默认使用内置模块集合
 */
export function registerBuiltinModules(
  source: Record<string, ManifestModule> = BUILTINS,
): void {
  for (const path of Object.keys(source).sort()) {
    const manifest = source[path]?.default
    if (manifest === undefined) {
      throw new Error(`内置模块 ${path} 没有默认导出的清单`)
    }
    registerModule(manifest)
  }
  registerBuiltinCardParts()
}
