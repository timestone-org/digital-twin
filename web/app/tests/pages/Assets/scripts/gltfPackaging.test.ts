/** @fileoverview glTF 本地资源打包、GLB 输出校验与异常拒绝契约测试。 */
import { loadTwinModel } from '@dt/three-core'
import { describe, expect, it, vi } from 'vitest'

import { packageGltf } from '@/pages/Assets/scripts/gltfPackaging'

const LIMIT = 8 * 1024 * 1024 // 测试用打包大小上限字节数
// 单像素 PNG 测试贴图字节
const PNG = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aassAAAAASUVORK5CYII=',
  ),
  (char) => char.charCodeAt(0),
)

/**
 * 构造测试用 glTF JSON 文件。
 * @param fields 合并到根文档的字段集合
 */
function json(fields: Record<string, unknown> = {}): File {
  return new File(
    [JSON.stringify({ asset: { version: '2.0' }, ...fields })],
    '模型.gltf',
    {
      type: 'model/gltf+json',
      lastModified: 128,
    },
  )
}

/**
 * 为测试文件附加相对目录路径。
 * @param file 目标文件对象
 * @param relativePath 文件夹内相对路径
 */
function inFolder(file: File, relativePath: string): File {
  Object.defineProperty(file, 'webkitRelativePath', { value: relativePath })
  return file
}

/**
 * 构造测试用二进制缓冲文件。
 * @param bytes 文件字节序列
 */
function buffer(...bytes: number[]): File {
  return new File([Uint8Array.from(bytes)], 'mesh.bin')
}

/**
 * 解析并校验 GLB 文件的文档与二进制内容。
 * @param file 待读取的 GLB 文件
 */
async function readGlb(file: File) {
  const bytes = await file.arrayBuffer()
  const header = new DataView(bytes)
  const jsonLength = header.getUint32(12, true)
  const binaryHeader = 20 + jsonLength
  const binaryLength = header.getUint32(binaryHeader, true)
  const text = new TextDecoder().decode(bytes.slice(20, binaryHeader))
  const document: unknown = JSON.parse(text)

  expect(header.getUint32(0, true)).toBe(0x46546c67)
  expect(header.getUint32(4, true)).toBe(2)
  expect(header.getUint32(8, true)).toBe(bytes.byteLength)
  expect(header.getUint32(16, true)).toBe(0x4e4f534a)
  expect(jsonLength % 4).toBe(0)
  expect(header.getUint32(binaryHeader + 4, true)).toBe(0x004e4942)
  expect(binaryLength % 4).toBe(0)

  return { document, binary: new Uint8Array(bytes.slice(binaryHeader + 8)) }
}

/** 验证 glTF 本地打包与异常拒绝行为。 */
describe('glTF 本地打包', () => {
  /** 验证无外置资源时原样返回原始 glTF 文件。 */
  it('没有外置资源时原样保留可直接上传的 glTF', async () => {
    const source = json({
      buffers: [
        { byteLength: 3, uri: 'data:application/octet-stream;base64,AQID' },
      ],
    })

    await expect(packageGltf(source, [], LIMIT)).resolves.toEqual({
      file: source,
      buffers: 0,
      images: 0,
    })
  })

  /** 验证多缓冲与贴图合并后保持索引一致并正确写入 GLB。 */
  it('合并多个缓冲和贴图，保留访问器、节点与动画索引并对齐写入 GLB', async () => {
    const accessors = [
      { bufferView: 1, componentType: 5121, count: 1, type: 'SCALAR' },
    ]
    const nodes = [{ name: '模型节点' }]
    const animations = [{ name: '转动', channels: [], samplers: [] }]
    const source = json({
      buffers: [
        { byteLength: 3, uri: 'data:application/octet-stream;base64,AQID' },
        { byteLength: 3, uri: 'mesh.bin' },
      ],
      bufferViews: [
        { buffer: 0, byteLength: 3 },
        { buffer: 1, byteOffset: 1, byteLength: 2 },
      ],
      images: [{ uri: 'wall.png', name: '贴图' }],
      accessors,
      nodes,
      animations,
    })
    const result = await packageGltf(
      source,
      [buffer(4, 5, 6, 7), new File([PNG], 'wall.png')],
      LIMIT,
    )

    expect(result).toMatchObject({ buffers: 1, images: 1 })
    expect(result.file).toMatchObject({
      name: '模型.glb',
      type: 'model/gltf-binary',
      lastModified: 128,
    })
    const packed = await readGlb(result.file)
    expect(packed.document).toMatchObject({
      buffers: [{ byteLength: 8 + PNG.length }],
      bufferViews: [
        { buffer: 0, byteOffset: 0, byteLength: 3 },
        { buffer: 0, byteOffset: 5, byteLength: 2 },
        { buffer: 0, byteOffset: 8, byteLength: PNG.length },
      ],
      images: [{ name: '贴图', mimeType: 'image/png', bufferView: 2 }],
      accessors,
      nodes,
      animations,
    })
    expect(JSON.stringify(packed.document)).not.toContain('"uri"')
    expect([...packed.binary.slice(0, 8)]).toEqual([1, 2, 3, 0, 4, 5, 6, 0])
    expect(packed.binary.slice(8, 8 + PNG.length)).toEqual(PNG)
    expect(packed.binary).toHaveLength(8 + PNG.length)
  })

  /** 验证二进制数据对齐且保持原始缓冲长度声明。 */
  it('对齐 BIN 块尾部且保持 JSON 声明的原始缓冲长度', async () => {
    const source = json({ buffers: [{ byteLength: 3, uri: 'mesh.bin' }] })
    const { file } = await packageGltf(source, [buffer(1, 2, 3)], LIMIT)

    const packed = await readGlb(file)
    expect(packed.document).toMatchObject({ buffers: [{ byteLength: 3 }] })
    expect([...packed.binary]).toEqual([1, 2, 3, 0])
  })

  /** 验证打包生成的 GLB 可被三维模型加载器正常解析。 */
  it('生成的 GLB 可以通过大屏现有的三维模型加载器解析', async () => {
    const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])
    const sidecar = new File([positions.buffer], 'mesh.bin')
    const source = json({
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [{ name: '泵壳', mesh: 0 }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
      buffers: [{ byteLength: sidecar.size, uri: 'mesh.bin' }],
      bufferViews: [{ buffer: 0, byteLength: sidecar.size }],
      accessors: [
        {
          bufferView: 0,
          componentType: 5126,
          count: 3,
          type: 'VEC3',
          min: [0, 0, 0],
          max: [1, 1, 0],
        },
      ],
    })
    const { file } = await packageGltf(source, [sidecar], LIMIT)
    const payload = await file.arrayBuffer()
    const download = vi.fn(() => Promise.resolve(new Response(payload)))
    vi.stubGlobal('fetch', download)
    try {
      const parsed = await loadTwinModel('/fake/packed.glb')
      expect(parsed.root.getObjectByName('泵壳')).toBeDefined()
      expect(download).toHaveBeenCalledTimes(1)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  /** 验证取消信号触发后不再读取配套资源。 */
  it('取消后不再读取配套资源', async () => {
    const controller = new AbortController()
    const model = json({ images: [{ uri: 'wall.png' }] })
    const selected = new File([PNG], 'wall.png')
    const readImage = vi.spyOn(selected, 'slice')
    const work = packageGltf(model, [selected], LIMIT, controller.signal)

    controller.abort()

    await expect(work).rejects.toMatchObject({ name: 'AbortError' })
    expect(readImage).not.toHaveBeenCalled()
  })

  /** 验证按相对路径匹配文件夹资源并解码文件名。 */
  it('按模型相对路径匹配选中文件夹内的资源并解码文件名', async () => {
    const source = inFolder(
      json({ images: [{ uri: '../贴图/wall%20color.png' }] }),
      '工厂/模型/模型.gltf',
    )
    const selected = inFolder(
      new File([PNG], 'wall color.png'),
      '工厂/贴图/wall color.png',
    )
    const other = inFolder(
      new File(['wrong'], 'wall color.png'),
      '另一份/贴图/wall color.png',
    )

    const result = await packageGltf(source, [source, selected, other], LIMIT)

    expect(result).toMatchObject({ buffers: 0, images: 1 })
    const packed = await readGlb(result.file)
    expect(packed.binary.slice(0, PNG.length)).toEqual(PNG)
  })

  /** 验证本地缓冲与内嵌贴图一并打包写入 GLB。 */
  it('将本地缓冲与内嵌贴图一并写入 GLB', async () => {
    const encoded = btoa(String.fromCharCode(...PNG))
    const source = json({
      buffers: [{ byteLength: 4, uri: 'mesh.bin' }],
      images: [{ uri: `data:image/png;base64,${encoded}` }],
    })
    const result = await packageGltf(source, [buffer(1, 2, 3, 4)], LIMIT)

    expect(result).toMatchObject({ buffers: 1, images: 0 })
    const { document, binary } = await readGlb(result.file)
    expect(document).toMatchObject({
      images: [{ bufferView: 0, mimeType: 'image/png' }],
    })
    expect(binary.slice(4, 4 + PNG.length)).toEqual(PNG)
  })

  /** 验证压缩扩展视图与原始回退数据偏移均被保留。 */
  it('保留可选 Meshopt 压缩视图与原始回退数据各自的偏移', async () => {
    const extension = 'EXT_meshopt_compression'
    const source = json({
      extensionsUsed: [extension],
      buffers: [
        { byteLength: 3, uri: 'mesh.bin' },
        { byteLength: 4, uri: 'fallback.bin' },
      ],
      bufferViews: [
        {
          buffer: 1,
          byteLength: 4,
          extensions: {
            [extension]: {
              buffer: 0,
              byteOffset: 1,
              byteLength: 2,
              mode: 'ATTRIBUTES',
              count: 1,
              byteStride: 4,
            },
          },
        },
      ],
    })
    const res = await packageGltf(
      source,
      [buffer(1, 2, 3), new File([new Uint8Array(4)], 'fallback.bin')],
      LIMIT,
    )

    const { document } = await readGlb(res.file)
    expect(document).toMatchObject({
      bufferViews: [
        {
          buffer: 0,
          byteOffset: 4,
          extensions: {
            [extension]: { buffer: 0, byteOffset: 1, byteLength: 2 },
          },
        },
      ],
    })
  })

  /** 验证各类非法或缺失外置资源会被拒绝并报告原因。 */
  it.each([
    ['文件未选择', 'mesh.bin', [], '缺少资源：mesh.bin'],
    ['同一路径重复', 'mesh.bin', [buffer(1), buffer(2)], '资源路径重复'],
    ['远程资源', 'https://example.invalid/mesh.bin', [], '相对路径'],
    ['所选目录以外', '../mesh.bin', [], '所选文件夹之外'],
    ['路径编码无效', 'mesh%GG.bin', [], '路径编码无效'],
    ['文件短于声明', 'mesh.bin', [buffer(1)], '缓冲文件比模型声明的小'],
  ])('拒绝%s并报告原因', async (_reason, uri, selected, message) => {
    const model = json({ buffers: [{ byteLength: 3, uri }] })
    await expect(packageGltf(model, selected, LIMIT)).rejects.toThrow(message)
  })

  /** 验证越过缓冲边界的视图会被拒绝。 */
  it('拒绝越过缓冲边界的视图', async () => {
    const source = json({
      buffers: [{ byteLength: 3, uri: 'mesh.bin' }],
      bufferViews: [{ buffer: 0, byteOffset: 2, byteLength: 2 }],
    })

    await expect(packageGltf(source, [buffer(1, 2, 3)], LIMIT)).rejects.toThrow(
      '缓冲区视图超出',
    )
  })

  /** 验证缺少必需解码器支持的模型会被拒绝。 */
  it('拒绝当前运行时缺少的必需解码器', async () => {
    const source = json({
      extensionsRequired: ['KHR_texture_basisu'],
      images: [{ uri: 'wall.ktx2' }],
    })

    await expect(packageGltf(source, [], LIMIT)).rejects.toThrow(
      '模型要求 KHR_texture_basisu 解码',
    )
  })

  /** 验证内容格式与声明不一致的贴图会被拒绝。 */
  it('拒绝实际内容与声明不一致的贴图', async () => {
    const source = json({
      images: [{ uri: 'wall.png', mimeType: 'image/jpeg' }],
    })

    await expect(
      packageGltf(source, [new File([PNG], 'wall.png')], LIMIT),
    ).rejects.toThrow('贴图内容与模型声明的格式不一致')
  })

  /** 验证大小上限校验覆盖完整的 GLB 文件体积。 */
  it('检查 GLB 完整大小，包括头部与对齐字节', async () => {
    const source = json({ buffers: [{ byteLength: 3, uri: 'mesh.bin' }] })
    await expect(packageGltf(source, [buffer(1, 2, 3)], 48)).rejects.toThrow(
      '超过 48 B',
    )
  })

  /** 验证无效 JSON 与不支持的模型版本会被报错拒绝。 */
  it('报告无效 JSON 和不支持的 glTF 版本', async () => {
    await expect(
      packageGltf(new File(['bad json'], '模型.gltf'), [], LIMIT),
    ).rejects.toThrow('无法读取 glTF JSON')
    await expect(
      packageGltf(json({ asset: { version: '1.0' } }), [], LIMIT),
    ).rejects.toThrow('请选择 glTF 2.0 文件')
  })
})
