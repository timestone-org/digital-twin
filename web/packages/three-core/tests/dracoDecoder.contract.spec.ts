/** @fileoverview 自托管 Draco 解码器与依赖包产物一致性及编码器排除契约。 */
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'

// 需要校验的自托管解码器文件名列表
const FILES = [
  'draco_decoder.js',
  'draco_decoder.wasm',
  'draco_wasm_wrapper.js',
] as const

const require = createRequire(import.meta.url)
// 上游 glTF 版解码器目录
const UPSTREAM = join(
  dirname(require.resolve('three/examples/jsm/loaders/DRACOLoader.js')),
  '../libs/draco/gltf',
)
const VENDORED = join(process.cwd(), 'app', 'public', 'draco') // 随构建发布的解码器目录

/** 验证自托管 Draco 解码器产物一致性与最小集合。 */
describe('自托管的 Draco 解码器', () => {
  /** 验证每个自托管解码器文件与上游依赖包逐字节一致。 */
  it.each(FILES)('%s 与 three 里那份逐字节一致', (name) => {
    const upstream = readFileSync(join(UPSTREAM, name))
    const vendored = readFileSync(join(VENDORED, name))

    expect(vendored.equals(upstream)).toBe(true)
  })

  /** 验证构建产物不包含服务端编码器文件。 */
  it('不许把编码器也发出去——那是服务端的活，且它有 900KB', () => {
    expect(() => readFileSync(join(VENDORED, 'draco_encoder.js'))).toThrow()
  })
})
