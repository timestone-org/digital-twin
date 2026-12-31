/**
 * @fileoverview 校验 2D 孪生编辑器与运行态共用 `@dt/twin2d` 中的标注渲染、背景求值与样式规则。
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const WEB_ROOT = process.cwd() // 前端工作区根目录
const EDITOR_DIR = join(WEB_ROOT, 'app', 'src', 'pages', 'Twin2dEditor') // 2D 编辑器源码目录
const PKG_SRC = join(WEB_ROOT, 'packages', 'twin2d', 'src') // @dt/twin2d 包源码目录
const SCSS = join(PKG_SRC, 'render', 'twin2d.scss') // 2D 渲染共享样式文件

const MIN_EDITOR_FILES = 30 // 编辑器源码文件数下限阈值

// 仅应存在于 @dt/twin2d 包内的共享实现记号
const PACKAGE_ONLY: readonly { what: string; token: string }[] = [
  { what: '标注形状', token: 'data-test="mark-shape"' },
  { what: '标注标签', token: 'data-test="mark-label"' },
  { what: '底图取值', token: '--t2-bg' },
  { what: '图案取值', token: '--t2-pattern' },
  { what: '底图的四档铺法', token: 'no-repeat' },
]

/**
 * 递归收集指定目录下的全部 TypeScript 与 Vue 源码文件。
 * @param dir 待扫描的目录路径
 */
function sourcesIn(dir: string): string[] {
  const found: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) {
      found.push(...sourcesIn(full))
      continue
    }
    if (entry.endsWith('.ts') || entry.endsWith('.vue')) found.push(full)
  }
  return found
}

/**
 * 移除源码文本中的块注释与整行注释。
 * @param source 原始源码文本
 */
function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*(?:\/\/|\/\/\/).*$/gm, '')
}

const EDITOR_FILES = sourcesIn(EDITOR_DIR) // 编辑器源码文件清单
// 去注释后的编辑器源码汇总
const EDITOR_SOURCE = EDITOR_FILES.map((file) =>
  stripComments(readFileSync(file, 'utf8')),
).join('\n')

/**
 * 读取编辑器目录中匹配指定文件名的源码内容。
 * @param name 目标文件名
 */
function editorFile(name: string): string {
  const path = EDITOR_FILES.find((file) => file.endsWith(name))
  if (path === undefined) throw new Error(`编辑器里没有 ${name}`)
  return readFileSync(path, 'utf8')
}

/** 校验编辑器与运行态共用同一份 2D 渲染实现。 */
describe('编辑器与运行态共用一份画法', () => {
  /** 确认编辑器源码文件扫描结果满足下限并包含标注层。 */
  it('扫到了编辑器的源码，别让扫描器对着空表报绿', () => {
    expect(EDITOR_FILES.length).toBeGreaterThan(MIN_EDITOR_FILES)
    expect(EDITOR_SOURCE).toContain('CanvasMarkLayer')
  })

  /** 校验编辑器未重复实现包内专有的标注与背景记号。 */
  it('只属于包里的那几个记号，编辑器一处都不写', () => {
    const copied = PACKAGE_ONLY.filter((item) =>
      EDITOR_SOURCE.includes(item.token),
    ).map((item) => item.what)

    expect(copied).toEqual([])
  })

  /** 确认共享记号仍存在于 @dt/twin2d 包源码中。 */
  it('那几个记号在包里确实还在，没有跟着改名', () => {
    const source = sourcesIn(PKG_SRC)
      .map((file) => readFileSync(file, 'utf8'))
      .join('\n')
    const missing = PACKAGE_ONLY.filter(
      (item) => !source.includes(item.token),
    ).map((item) => item.what)

    expect(missing).toEqual([])
  })

  /** 确认编辑器标注层引入了包内共享的标注形状组件。 */
  it('编辑器的标注层挂的是包里那一份形状件', () => {
    expect(editorFile('CanvasMarkLayer.vue')).toContain(
      "import { Twin2dMarkShape } from '@dt/twin2d'",
    )
  })

  /** 确认编辑器画布复用包内背景求值函数。 */
  it('编辑画布调的是包里那一份底两层求值', () => {
    expect(editorFile('CanvasGrid.vue')).toContain('canvasBackdropStyles')
  })

  /** 确认背景样式规则集中在包内样式表并由两侧共同引用。 */
  it('消费那两个属性的规则只在包的样式表里，两个宿主挂同一对类名', () => {
    const scss = readFileSync(SCSS, 'utf8')

    expect(scss).toContain('.t2-backdrop {')
    expect(scss).toContain('.t2-backdrop-pattern {')
    expect(editorFile('CanvasGrid.vue')).toContain('t2-backdrop-pattern')
    expect(
      readFileSync(join(PKG_SRC, 'render', 'Twin2dStage.vue'), 'utf8'),
    ).toContain('t2-backdrop-pattern')
  })
})
