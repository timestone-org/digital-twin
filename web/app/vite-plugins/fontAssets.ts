/** @fileoverview 为构建后的 TrueType 字体预生成 HTTP gzip 表示。 */
import { gzipSync } from 'node:zlib'
import type { Plugin } from 'vite'

const HASHED_TTF = /^assets\/[^/]+-[A-Za-z0-9_-]{8,64}\.ttf$/i // 带哈希的 TTF 字体资源路径匹配规则

/** 创建字体资源预压缩插件。 */
export function fontAssets(): Plugin {
  return {
    name: 'dt-font-assets',
    apply: 'build',
    /**
     * 为构建产物中的 TTF 字体生成 gzip 副本。
     * @param _options 输出配置项
     * @param bundle 当前构建产物集合
     */
    generateBundle(_options, bundle) {
      for (const file of Object.values(bundle)) {
        if (file.type !== 'asset' || !HASHED_TTF.test(file.fileName)) continue
        this.emitFile({
          type: 'asset',
          fileName: file.fileName + '.gz',
          source: gzipSync(file.source, { level: 9 }),
        })
      }
    },
  }
}
