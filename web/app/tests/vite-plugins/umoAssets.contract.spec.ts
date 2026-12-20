// @vitest-environment node
/** @fileoverview 校验报告同源资源均来自锁定依赖且不复用预打包产物。 */
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import { expect, it } from 'vitest'
import { umoAssets } from '../../vite-plugins/umoAssets'

// 应用根目录路径
const APP_ROOT = fileURLToPath(new URL('../..', import.meta.url))
const require = createRequire(path.join(APP_ROOT, 'package.json'))
// 资源构建与压缩的用例超时时间（毫秒）
const ASSET_BUILD_TIMEOUT_MS = 120_000

/** 验证生成的公式、图表与 Mermaid 资源来自锁定依赖且版本一致。 */
it(
  '生成的公式、图表与 Mermaid 使用同一锁文件的安全资源',
  async () => {
    const directory = await fs.mkdtemp(
      path.join(os.tmpdir(), 'umo-assets-contract-'),
    )
    const output = path.join(directory, 'dist')
    const entry = path.join(directory, 'entry.js')
    await fs.writeFile(entry, 'export const fixture = true\n')
    try {
      await build({
        configFile: false,
        root: APP_ROOT,
        plugins: [umoAssets()],
        logLevel: 'silent',
        build: {
          outDir: output,
          lib: { entry, formats: ['es'], fileName: 'fixture' },
        },
      })
      const assetRoot = path.join(output, 'umo-assets', 'libs')
      expect(
        await fs.readFile(path.join(assetRoot, 'katex/katex.min.js')),
      ).toEqual(await fs.readFile(require.resolve('katex/dist/katex.min.js')))
      expect(
        await fs.readFile(path.join(assetRoot, 'katex/katex.min.css')),
      ).toEqual(await fs.readFile(require.resolve('katex/dist/katex.min.css')))
      expect(
        await fs.readFile(path.join(assetRoot, 'echarts/echarts.min.js')),
      ).toEqual(
        await fs.readFile(require.resolve('echarts/dist/echarts.min.js')),
      )
      const mermaid = await fs.readFile(
        path.join(assetRoot, 'mermaid/mermaid.min.js'),
        'utf8',
      )
      const requireFromMermaid = createRequire(require.resolve('mermaid'))
      const sanitizer: unknown = requireFromMermaid('dompurify')
      if (
        typeof sanitizer !== 'function' ||
        !('version' in sanitizer) ||
        typeof sanitizer.version !== 'string'
      ) {
        throw new Error('无法读取 Mermaid 解析到的 DOMPurify 版本')
      }
      expect(sanitizer.version).toMatch(/^\d+\.\d+\.\d+\b/)
      expect(mermaid).toContain(`.version=${JSON.stringify(sanitizer.version)}`)
      expect(mermaid).toContain('0.18.2')
      expect(mermaid).toContain('globalThis.mermaid')
      expect(
        await fs.readdir(path.join(assetRoot, 'katex/fonts')),
      ).not.toHaveLength(0)
    } finally {
      await fs.rm(directory, { recursive: true, force: true })
    }
  },
  ASSET_BUILD_TIMEOUT_MS,
)
