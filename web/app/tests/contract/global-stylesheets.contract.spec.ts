/** @fileoverview 校验各包导出的全局样式表均已在应用入口引入且无过期色彩类。 */
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const WEB_ROOT = process.cwd() // 前端工作区根目录
const PACKAGES = join(WEB_ROOT, 'packages') // 工作区包目录
const STYLE_ENTRY = join(WEB_ROOT, 'app', 'src', 'styles', 'index.scss') // 应用样式入口文件
const MAIN = join(WEB_ROOT, 'app', 'src', 'main.ts') // 应用脚本入口文件

const MIN_SHEETS = 4 // 预期导出样式表最小数量

/** 包对外导出的样式表子路径描述。 */
interface Sheet {
  specifier: string
}

/** 扫描并收集所有工作区包导出的样式表子路径。 */
function exportedSheets(): Sheet[] {
  const found: Sheet[] = []
  for (const name of readdirSync(PACKAGES)) {
    const manifest: unknown = JSON.parse(
      readFileSync(join(PACKAGES, name, 'package.json'), 'utf8'),
    )
    const exports =
      typeof manifest === 'object' && manifest !== null && 'exports' in manifest
        ? manifest.exports
        : undefined
    if (typeof exports !== 'object' || exports === null) continue
    for (const key of Object.keys(exports)) {
      if (!key.endsWith('.scss')) continue
      found.push({ specifier: `@dt/${name}/${key.replace('./', '')}` })
    }
  }
  return found
}

const SHEETS = exportedSheets() // 已扫描到的导出样式表列表
// 应用入口文件合并文本
const APP_ENTRIES = [STYLE_ENTRY, MAIN]
  .map((path) => readFileSync(path, 'utf8'))
  .join('\n')

/** 验证工作区包导出的全局样式表均已在应用入口引入。 */
describe('包导出的全局样式表都被应用壳引了', () => {
  /** 验证扫描结果达到最小数量并包含关键样式表。 */
  it('扫得出导出来，别让扫描器对着空表报绿', () => {
    expect(SHEETS.length).toBeGreaterThanOrEqual(MIN_SHEETS)
    expect(SHEETS.map((sheet) => sheet.specifier)).toContain(
      '@dt/twin2d/twin2d.scss',
    )
  })

  /** 验证每份导出样式表都在样式入口或脚本入口中引入。 */
  it('每一份都在 index.scss 或 main.ts 里出现过', () => {
    const missing = SHEETS.filter(
      (sheet) => !APP_ENTRIES.includes(sheet.specifier),
    ).map((sheet) => sheet.specifier)

    expect(missing).toEqual([])
  })

  /** 验证装饰位图样式表独立从脚本入口引入。 */
  it('装饰位图那一份单独走 main.ts，不并进 index.scss', () => {
    expect(readFileSync(MAIN, 'utf8')).toContain('@dt/tokens/decor.scss')
    expect(readFileSync(STYLE_ENTRY, 'utf8')).not.toContain('decor.scss')
  })

  /** 验证应用入口仅引用包的公开导出路径。 */
  it('引的是包的公开子路径，不深链进包里的目录', () => {
    expect(APP_ENTRIES).not.toContain('@dt/tokens/src/')
    expect(APP_ENTRIES).not.toContain('@dt/twin2d/src/')
    expect(APP_ENTRIES).not.toContain('packages/')
  })
})

/** 验证组件模板中未使用已废弃的色彩工具类。 */
it('Vue 模板不用构建不会生成的旧色彩类', () => {
  const src = join(WEB_ROOT, 'app', 'src')
  const vueFiles = readdirSync(src, {
    recursive: true,
    encoding: 'utf8',
  }).filter((file) => file.endsWith('.vue'))
  const obsolete =
    /(?:^|[\s"'])(?:text-secondary|text-primary|bg-bg-surface)(?=[\s"'])/
  const invalid = vueFiles.filter((file) =>
    obsolete.test(readFileSync(join(src, file), 'utf8')),
  )

  expect(vueFiles.length).toBeGreaterThan(100)
  expect(invalid).toEqual([])
})
