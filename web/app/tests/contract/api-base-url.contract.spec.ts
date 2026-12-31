/** @fileoverview 校验接口封装路径不重复包含后端服务前缀。 */
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

const API_DIR = join(process.cwd(), 'app/src/api') // 接口封装文件目录

// 各后端服务的接口路径前缀
const PREFIXES = [
  '/api/v1/auth',
  '/api/v1/platform',
  '/api/v1/assistant',
  '/api/v1/knowledge',
  '/api/v1/opcua',
  '/api/v1/realtime',
]

/**
 * 提取文本中的绝对路径字面量列表。
 * @param text 待扫描的源码文本
 */
function pathsIn(text: string): string[] {
  const found = [...text.matchAll(/(?:'|`)(\/[a-zA-Z0-9_\-./${}:]*)/g)]
  return found.map((one) => one[1] ?? '')
}

const FILES = readdirSync(API_DIR).filter((name) => name.endsWith('.ts')) // 待校验的接口封装文件名列表

/** 校验接口封装文件中的请求路径契约。 */
describe('接口封装的路径不重复带服务前缀', () => {
  /** 验证已扫描到接口封装文件。 */
  it('确实扫到了一批封装文件', () => {
    expect(FILES.length).toBeGreaterThan(10)
  })

  /** 验证单个接口封装文件的路径不含服务前缀。 */
  it.each(FILES)('%s', (name) => {
    const text = readFileSync(join(API_DIR, name), 'utf8')
    const code = text
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '')
    const offending = pathsIn(code).filter((path) =>
      PREFIXES.some((prefix) => path.startsWith(prefix)),
    )

    expect(offending).toEqual([])
  })
})
