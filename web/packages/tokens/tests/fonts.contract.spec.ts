/**
 * @fileoverview 验证内置字体原件完整性、授权文件保留与字体令牌收敛契约。
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const HERE = path.dirname(fileURLToPath(import.meta.url)) // 当前契约测试文件所在目录。
// HarmonyOS Sans SC 字体文件路径。
const FONT_FILE = path.resolve(
  HERE,
  '../src/fonts/harmonyos-sans-sc/HarmonyOS_Sans_SC_Regular.ttf',
)
// HarmonyOS Sans SC 授权文件路径。
const LICENSE_FILE = path.resolve(
  HERE,
  '../src/fonts/harmonyos-sans-sc/LICENSE.txt',
)
const DS_FONT_FILE = path.resolve(HERE, '../src/fonts/ds-digital/DS-DIGI.TTF') // DS-Digital 字体文件路径。
// DS-Digital 授权文件路径。
const DS_LICENSE_FILE = path.resolve(
  HERE,
  '../src/fonts/ds-digital/DIGITAL.TXT',
)
const FONT_SCSS = readFileSync(path.resolve(HERE, '../src/fonts.scss'), 'utf-8') // 字体声明样式表全文。
// 设计令牌样式表全文。
const TOKENS_SCSS = readFileSync(
  path.resolve(HERE, '../src/tokens.scss'),
  'utf-8',
)

/** 验证内置字体资源原件、授权与字体令牌配置契约。 */
describe('HarmonyOS Sans SC 资源', () => {
  /** 验证鸿蒙字体文件校验和与官方原件一致。 */
  it('字体文件是 OpenHarmony 官方未修改原件', () => {
    const digest = createHash('sha256')
      .update(readFileSync(FONT_FILE))
      .digest('hex')

    expect(digest).toBe(
      '8b193c486e7fd959598d209e3974b5f3838f07384239a9f4d05d45d06e6116ae',
    )
  })

  /** 验证鸿蒙字体授权文件完整并由独立样式入口加载。 */
  it('保留完整字体授权，并由独立 SCSS 入口加载原始 TTF', () => {
    const license = readFileSync(LICENSE_FILE, 'utf-8')

    expect(license).toContain('HarmonyOS Sans Fonts License Agreement')
    expect(FONT_SCSS).toContain(
      "url('./fonts/harmonyos-sans-sc/HarmonyOS_Sans_SC_Regular.ttf')",
    )
    expect(FONT_SCSS).toContain("font-family: 'HarmonyOS Sans SC'")
    expect(FONT_SCSS).toContain('font-display: swap')
  })

  /** 验证 DS-Digital 字体校验和、授权与样式加载声明一致。 */
  it('DS-Digital 保持作者原件、保留授权并由字体入口加载', () => {
    const digest = createHash('sha256')
      .update(readFileSync(DS_FONT_FILE))
      .digest('hex')
    const license = readFileSync(DS_LICENSE_FILE, 'utf-8')

    expect(digest).toBe(
      '87eb14d41eeeac0bd7fe0c62ece05134bbf1ee8059b6e3e701d7f4a7799506dc',
    )
    expect(license).toContain('DS-Digital (Normal, Bold, Italic, Bold Italic)')
    expect(license).toContain('$45 US')
    expect(FONT_SCSS).toContain("font-family: 'DS-Digital'")
    expect(FONT_SCSS).toContain(
      "url('./fonts/ds-digital/DS-DIGI.TTF') format('truetype')",
    )
  })

  /** 验证 DS-Digital 未被设为全局管理端默认正文字体。 */
  it('DS-Digital 只进入大屏候选栈，不进入全局管理页面字体', () => {
    expect(TOKENS_SCSS).toContain('--font-family-ds-digital:')
    expect(TOKENS_SCSS).not.toContain(
      '--font-sans: var(--font-family-ds-digital)',
    )
  })

  /** 验证正文、标题与读数默认字体收敛到鸿蒙并保留等宽语义。 */
  it('正文、标题与读数缺省都收敛到鸿蒙，等宽技术文本保留专用语义', () => {
    expect(TOKENS_SCSS).toContain('--font-display: var(--font-family-harmony)')
    expect(TOKENS_SCSS).toContain('--font-sans: var(--font-family-harmony)')
    expect(TOKENS_SCSS).toContain(
      '--font-digit-base: var(--font-family-harmony)',
    )
    expect(TOKENS_SCSS).toContain('--font-digit: var(--font-digit-base)')
    expect(TOKENS_SCSS).toContain('--font-mono: ui-monospace')
  })
})
