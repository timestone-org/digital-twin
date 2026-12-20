/** @fileoverview 用已选择的本地资源将 glTF 2.0 打包成独立 GLB。 */
import { formatSize } from '@/utils/filesize'

export const MAX_GLTF_JSON_BYTES = 32 * 1024 * 1024 // 单个 glTF 描述文件字节上限
const MAX_GLB_BYTES = 0xffffffff // GLB 文件总字节上限
const GLB_MAGIC = 0x46546c67 // GLB 文件头魔数标识
const GLB_VERSION = 2 // GLB 格式版本号
const JSON_CHUNK = 0x4e4f534a // GLB JSON 数据块类型标识
const BIN_CHUNK = 0x004e4942 // GLB 二进制数据块类型标识
const GLB_JSON_HEADER_BYTES = 20 // GLB 文件头与 JSON 块头总字节数
const CHUNK_HEADER_BYTES = 8 // GLB 单个数据块头部字节数
const JSON_SPACE = 0x20 // JSON 块对齐填充空格字节
const ALIGNMENT = 4 // GLB 数据块字节对齐粒度
const MESHOPT = ['EXT_meshopt_compression', 'KHR_meshopt_compression'] // 网格压缩扩展名列表
const UNAVAILABLE_DECODERS = [...MESHOPT, 'KHR_texture_basisu'] // 当前不支持解码的扩展名列表

/** 通用 JSON 对象结构。 */
type JsonObject = Record<string, unknown>

/** 打包后的 glTF 模型文件与外置资源统计。 */
export interface GltfPackage {
  file: File
  /** 已打包的本地外置缓冲和贴图引用数。 */
  buffers: number
  images: number
}

/** 拆分后的 glTF 文档核心字段集合。 */
interface GltfDocument {
  json: JsonObject
  buffers: JsonObject[]
  bufferViews: JsonObject[]
  images: JsonObject[]
}

/** 待写入 GLB 的二进制数据块累积状态。 */
interface BinaryChunk {
  parts: BlobPart[]
  byteLength: number
  limit: number
}

/** 单个原缓冲区在新二进制块中的位置映射。 */
interface BufferMapping {
  offset: number
  byteLength: number
}

/** 根据资源 URI 读取对应二进制内容的函数签名。 */
type ReadResource = (uri: string) => Blob

/**
 * 将未知值校验为 JSON 对象。
 * @param value 待校验的值
 * @param label 错误提示中的字段名称
 */
function object(value: unknown, label: string): JsonObject {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${label}的数据格式不正确。`)
  }
  return { ...value }
}

/**
 * 将未知值校验为 JSON 对象列表。
 * @param value 待校验的值
 * @param label 错误提示中的字段名称
 */
function objectList(value: unknown, label: string): JsonObject[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new Error(`${label}必须是列表。`)
  return value.map((item, i) => object(item, `${label}第 ${i + 1} 项`))
}

/**
 * 将未知值校验为不小于下限的安全整数。
 * @param value 待校验的值
 * @param label 错误提示中的字段名称
 * @param min 允许的最小值
 */
function integer(value: unknown, label: string, min = 0): number {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < min
  ) {
    throw new Error(`${label}无效。`)
  }
  return value
}

/**
 * 校验 glTF 2.0 版本并提取文档各核心区块。
 * @param raw 解析后的 JSON 数据
 */
function splitDocument(raw: unknown): GltfDocument {
  const json = object(raw, 'glTF')
  const asset = object(json.asset, 'glTF 版本')
  if (asset.version !== '2.0') {
    throw new Error('请选择 glTF 2.0 文件，或从建模工具导出 GLB。')
  }
  return {
    json,
    buffers: objectList(json.buffers, '缓冲区'),
    bufferViews: objectList(json.bufferViews, '缓冲区视图'),
    images: objectList(json.images, '贴图'),
  }
}

/**
 * 读取并解析 glTF 源描述文件。
 * @param source 源 glTF 文件
 * @param signal 可选的中止信号
 */
async function readDocument(
  source: File,
  signal: AbortSignal | undefined,
): Promise<GltfDocument> {
  if (source.size > MAX_GLTF_JSON_BYTES) {
    throw new Error(
      `glTF 描述超过 ${formatSize(MAX_GLTF_JSON_BYTES)}，请导出 GLB 后上传。`,
    )
  }
  let raw: unknown
  try {
    const bytes = await source.arrayBuffer()
    signal?.throwIfAborted()
    raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    signal?.throwIfAborted()
    throw new Error('无法读取 glTF JSON，请检查模型文件或重新导出。')
  }
  return splitDocument(raw)
}

/**
 * 提取并校验资源项中的 URI 字符串。
 * @param item 缓冲区或贴图对象
 */
function uriOf(item: JsonObject): string | undefined {
  const uri = item.uri
  if (uri === undefined) return undefined
  if (typeof uri !== 'string' || uri.trim() === '') {
    throw new Error('glTF 资源地址无效。')
  }
  return uri
}

/**
 * 判断 URI 是否为内嵌 Data URI。
 * @param uri 待判断的资源地址
 */
function isDataUri(uri: string): boolean {
  return uri.slice(0, 5).toLowerCase() === 'data:'
}

/**
 * 统计引用外部本地文件的资源数量。
 * @param items 缓冲区或贴图对象列表
 */
function localCount(items: readonly JsonObject[]): number {
  return items.filter((item) => {
    const uri = uriOf(item)
    return uri !== undefined && !isDataUri(uri)
  }).length
}

/**
 * 获取已选文件在目录选择中的相对路径或文件名。
 * @param file 本地文件对象
 */
function selectedPath(file: File): string {
  return file.webkitRelativePath || file.name
}

/**
 * 将 URI 路径片段解码为安全的本地文件名。
 * @param encoded URL 编码后的路径片段
 */
function decodeSegment(encoded: string): string {
  let segment: string
  try {
    segment = decodeURIComponent(encoded)
  } catch {
    throw new Error('glTF 资源路径编码无效。')
  }
  if (
    segment.includes('/') ||
    segment.includes('\\') ||
    segment.includes('\0')
  ) {
    throw new Error('glTF 资源路径包含不支持的字符。')
  }
  return segment
}

/**
 * 将相对资源 URI 解析为所选目录内的规范路径。
 * @param sourcePath 源 glTF 文件路径
 * @param uri 资源相对地址
 */
function resolvePath(sourcePath: string, uri: string): string {
  if (/^[a-z][a-z\d+.-]*:/iu.test(uri) || /^[/\\]|[?#]/u.test(uri)) {
    throw new Error('glTF 只支持使用相对路径引用本地资源。')
  }
  const path = sourcePath.split('/').slice(0, -1)
  const rootDepth = Math.min(path.length, 1)
  for (const value of uri.split('/')) {
    const segment = decodeSegment(value)
    if (segment === '.' || segment === '') continue
    if (segment === '..') {
      if (path.length <= rootDepth)
        throw new Error('glTF 资源位于所选文件夹之外。')
      path.pop()
    } else {
      path.push(segment)
    }
  }
  return path.join('/')
}

/**
 * 将 Base64 Data URI 解码为二进制资源。
 * @param uri 内嵌资源地址
 */
function decodeDataUri(uri: string): Blob {
  const match = /^data:([^;,]*);base64,([\s\S]*)$/iu.exec(uri)
  if (match?.[2] === undefined)
    throw new Error('glTF 内嵌资源应使用 Base64 数据。')
  try {
    const bytes = Uint8Array.from(atob(match[2]), (char) => char.charCodeAt(0))
    return new Blob([bytes], { type: match[1] ?? '' })
  } catch {
    throw new Error('glTF 内嵌资源的 Base64 数据无效。')
  }
}

/**
 * 解析文档内所有外置资源的本地路径并记录被引用路径。
 * @param document 拆分后的 glTF 文档
 * @param sourcePath 源 glTF 文件路径
 * @param referencedPaths 用于收集已引用路径的集合
 */
function resolveResources(
  document: GltfDocument,
  sourcePath: string,
  referencedPaths: Set<string>,
): Map<string, string | Error> {
  const paths = new Map<string, string | Error>()
  for (const item of [...document.buffers, ...document.images]) {
    const uri = uriOf(item)
    if (uri === undefined || isDataUri(uri) || paths.has(uri)) continue
    try {
      const path = resolvePath(sourcePath, uri)
      paths.set(uri, path)
      if (path !== sourcePath) referencedPaths.add(path)
    } catch (error) {
      paths.set(
        uri,
        error instanceof Error ? error : new Error('glTF 资源地址无效。'),
      )
    }
  }
  return paths
}

/**
 * 创建按 URI 读取本地文件或内嵌数据的读取器。
 * @param selected 已选择的本地文件列表
 * @param paths 已解析的资源路径映射
 * @param signal 可选的中止信号
 */
function resourceReader(
  selected: readonly File[],
  paths: ReadonlyMap<string, string | Error>,
  signal: AbortSignal | undefined,
): ReadResource {
  const index = new Map<string, File | null>()
  for (const file of selected) {
    const path = selectedPath(file)
    const previous = index.get(path)
    index.set(path, previous === undefined || previous === file ? file : null)
  }
  return (uri) => {
    signal?.throwIfAborted()
    if (isDataUri(uri)) return decodeDataUri(uri)
    const path = paths.get(uri)
    if (path instanceof Error) throw path
    if (path === undefined) throw new Error('glTF 资源地址无效。')
    const file = index.get(path)
    if (file === null)
      throw new Error(`资源路径重复：${path}。请选择一份对应文件。`)
    if (file === undefined)
      throw new Error(`缺少资源：${path}。请选择包含模型和配套资源的文件夹。`)
    return file
  }
}

/**
 * 计算按字节对齐所需的填充长度。
 * @param size 当前字节长度
 */
function paddingOf(size: number): number {
  return (ALIGNMENT - (size % ALIGNMENT)) % ALIGNMENT
}

/**
 * 校验目标字节数是否超过上限。
 * @param size 待校验字节数
 * @param limit 允许的字节上限
 */
function checkSize(size: number, limit: number): void {
  if (size > limit)
    throw new Error(`打包后将超过 ${formatSize(limit)} 的上传上限。`)
}

/**
 * 将二进制数据对齐后追加到数据块并返回起始偏移。
 * @param chunk 目标二进制数据块
 * @param blob 待追加的数据
 */
function appendBytes(chunk: BinaryChunk, blob: Blob): number {
  const padding = paddingOf(chunk.byteLength)
  const offset = chunk.byteLength + padding
  checkSize(offset + blob.size, chunk.limit)
  if (padding !== 0) chunk.parts.push(new Uint8Array(padding))
  chunk.parts.push(blob)
  chunk.byteLength = offset + blob.size
  return offset
}

/**
 * 合并所有缓冲区数据并返回各缓冲区的新偏移映射。
 * @param buffers 原缓冲区定义列表
 * @param read 资源读取器
 * @param chunk 目标二进制数据块
 */
function mergeBuffers(
  buffers: readonly JsonObject[],
  read: ReadResource,
  chunk: BinaryChunk,
): BufferMapping[] {
  return buffers.map((buffer) => {
    const uri = uriOf(buffer)
    if (uri === undefined)
      throw new Error('glTF 缓冲区缺少数据来源，请重新导出模型。')
    const byteLength = integer(buffer.byteLength, '缓冲区字节数', 1)
    const data = read(uri)
    if (data.size < byteLength)
      throw new Error('缓冲文件比模型声明的小，请选择原始配套文件。')
    const offset = appendBytes(chunk, data.slice(0, byteLength))
    return { offset, byteLength }
  })
}

/**
 * 将单个缓冲区视图重映射到合并后的单一缓冲区。
 * @param view 原缓冲区视图定义
 * @param mappings 缓冲区位置映射列表
 */
function rebaseView(
  view: JsonObject,
  mappings: readonly BufferMapping[],
): JsonObject {
  const index = integer(view.buffer, '缓冲区索引')
  const mapping = mappings[index]
  const offset = integer(
    view.byteOffset === undefined ? 0 : view.byteOffset,
    '缓冲区偏移',
  )
  const length = integer(view.byteLength, '缓冲区视图字节数', 1)
  if (mapping === undefined || length > mapping.byteLength - offset) {
    throw new Error('缓冲区视图超出模型声明的范围。')
  }
  return { ...view, buffer: 0, byteOffset: mapping.offset + offset }
}

/**
 * 重映射缓冲区视图扩展中的压缩数据偏移。
 * @param value 视图扩展对象
 * @param mappings 缓冲区位置映射列表
 */
function rebaseExtensions(
  value: unknown,
  mappings: readonly BufferMapping[],
): JsonObject {
  const extensions = object(value, '缓冲区视图扩展')
  for (const name of MESHOPT) {
    if (extensions[name] !== undefined) {
      extensions[name] = rebaseView(object(extensions[name], name), mappings)
    }
  }
  return extensions
}

/**
 * 批量重映射所有缓冲区视图及其扩展字段。
 * @param views 原缓冲区视图列表
 * @param mappings 缓冲区位置映射列表
 */
function mergeViews(
  views: readonly JsonObject[],
  mappings: readonly BufferMapping[],
): JsonObject[] {
  return views.map((view) => {
    const rebased = rebaseView(view, mappings)
    if (view.extensions !== undefined)
      rebased.extensions = rebaseExtensions(view.extensions, mappings)
    return rebased
  })
}

/**
 * 判断扩展名是否存在于 glTF 扩展声明列表中。
 * @param value 待检查的扩展列表
 * @param name 目标扩展名
 */
function extensionListed(value: unknown, name: string): boolean {
  return Array.isArray(value) && value.includes(name)
}

/**
 * 校验模型必需扩展是否存在当前不支持的解码器。
 * @param json glTF 根对象
 */
function checkRequiredDecoders(json: JsonObject): void {
  const missing = UNAVAILABLE_DECODERS.find((name) =>
    extensionListed(json.extensionsRequired, name),
  )
  if (missing !== undefined) {
    throw new Error(
      `模型要求 ${missing} 解码。请重新导出包含可读取回退资源的模型。`,
    )
  }
}

// 支持识别的贴图文件魔数签名表
const IMAGE_HEADERS = [
  {
    mime: 'image/png',
    bytes: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    offset: 0,
  },
  { mime: 'image/jpeg', bytes: [0xff, 0xd8, 0xff], offset: 0 },
  {
    mime: 'image/webp',
    bytes: [0x57, 0x45, 0x42, 0x50],
    offset: 8,
    extension: 'EXT_texture_webp',
  },
  {
    mime: 'image/ktx2',
    bytes: [
      0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a,
    ],
    offset: 0,
    extension: 'KHR_texture_basisu',
  },
]
const IMAGE_HEADER_BYTES = 12 // 识别贴图格式需读取的文件头字节数

/**
 * 识别并校验贴图数据的 MIME 类型。
 * @param data 贴图二进制数据
 * @param image 贴图声明对象
 * @param json glTF 根对象
 */
async function imageMime(
  data: Blob,
  image: JsonObject,
  json: JsonObject,
): Promise<string> {
  const prefix = new Uint8Array(
    await data.slice(0, IMAGE_HEADER_BYTES).arrayBuffer(),
  )
  const format = IMAGE_HEADERS.find(({ bytes, offset }) =>
    bytes.every((byte, i) => prefix[i + offset] === byte),
  )
  if (
    format === undefined ||
    (format.extension !== undefined &&
      !extensionListed(json.extensionsUsed, format.extension))
  ) {
    throw new Error(
      '贴图格式不受支持，请选择模型原有贴图或导出 PNG、JPEG 格式。',
    )
  }
  if (image.mimeType !== undefined && image.mimeType !== format.mime) {
    throw new Error('贴图内容与模型声明的格式不一致。')
  }
  return format.mime
}

/** 贴图内嵌打包所需的共享上下文。 */
interface ImagePacking {
  json: JsonObject
  sourceViews: number
  views: JsonObject[]
  read: ReadResource
  chunk: BinaryChunk
  signal: AbortSignal | undefined
}

/**
 * 将单张外置贴图内嵌进二进制数据块并更新引用。
 * @param image 原贴图对象
 * @param packing 贴图打包上下文
 */
async function embedImage(
  image: JsonObject,
  packing: ImagePacking,
): Promise<JsonObject> {
  packing.signal?.throwIfAborted()
  const uri = uriOf(image)
  if (uri === undefined) {
    const index = integer(image.bufferView, '贴图缓冲区视图')
    if (index >= packing.sourceViews || typeof image.mimeType !== 'string') {
      throw new Error('贴图缺少有效的缓冲区视图或类型。')
    }
    return image
  }
  if (image.bufferView !== undefined)
    throw new Error('贴图同时声明了文件和缓冲区来源。')
  const data = packing.read(uri)
  const mimeType = await imageMime(data, image, packing.json)
  packing.signal?.throwIfAborted()
  const bufferView = packing.views.length
  const byteOffset = appendBytes(packing.chunk, data)
  packing.views.push({ buffer: 0, byteOffset, byteLength: data.size })
  const embedded: JsonObject = { ...image, bufferView, mimeType }
  delete embedded.uri
  return embedded
}

/**
 * 批量内嵌文档中的所有贴图资源。
 * @param images 原贴图列表
 * @param packing 贴图打包上下文
 */
async function embedImages(
  images: readonly JsonObject[],
  packing: ImagePacking,
): Promise<JsonObject[]> {
  const embedded = []
  for (const image of images) embedded.push(await embedImage(image, packing))
  return embedded
}

/**
 * 将无符号整数数组编码为小端字节序缓冲区。
 * @param words 待编码的 32 位整数列表
 */
function littleEndianWords(words: readonly number[]): ArrayBuffer {
  const array = new ArrayBuffer(words.length * ALIGNMENT)
  const view = new DataView(array)
  words.forEach((word, i) => view.setUint32(i * ALIGNMENT, word, true))
  return array
}

/**
 * 将 JSON 描述与二进制块封装为独立 GLB 文件。
 * @param json 输出 glTF 描述对象
 * @param chunk 合并后的二进制数据块
 * @param source 源 glTF 文件
 */
function encodeGlb(json: JsonObject, chunk: BinaryChunk, source: File): File {
  const encoded = new TextEncoder().encode(JSON.stringify(json))
  const jsonPadding = paddingOf(encoded.length)
  const binPadding = paddingOf(chunk.byteLength)
  const jsonSize = encoded.length + jsonPadding
  const binSize = chunk.byteLength + binPadding
  const size = GLB_JSON_HEADER_BYTES + jsonSize + CHUNK_HEADER_BYTES + binSize
  checkSize(size, chunk.limit)
  const header = littleEndianWords([
    GLB_MAGIC,
    GLB_VERSION,
    size,
    jsonSize,
    JSON_CHUNK,
  ])
  const binaryHeader = littleEndianWords([binSize, BIN_CHUNK])
  return new File(
    [
      header,
      encoded,
      new Uint8Array(jsonPadding).fill(JSON_SPACE),
      binaryHeader,
      ...chunk.parts,
      new Uint8Array(binPadding),
    ],
    source.name.replace(/\.gltf$/iu, '') + '.glb',
    { type: 'model/gltf-binary', lastModified: source.lastModified },
  )
}

/**
 * 使用已选文件将 glTF 打包为 GLB；无外置资源时保留原文件。
 * @param source 源 glTF 文件
 * @param selected 已选择的本地文件列表
 * @param maxBytes 允许的打包体积上限
 * @param signal 可选的中止信号
 * @param referencedPaths 用于收集已引用路径的集合
 */
export async function packageGltf(
  source: File,
  selected: readonly File[],
  maxBytes: number,
  signal?: AbortSignal,
  referencedPaths = new Set<string>(),
): Promise<GltfPackage> {
  signal?.throwIfAborted()
  const document = await readDocument(source, signal)
  const buffers = localCount(document.buffers)
  const images = localCount(document.images)
  if (buffers === 0 && images === 0) return { file: source, buffers, images }

  const paths = resolveResources(
    document,
    selectedPath(source),
    referencedPaths,
  )
  checkRequiredDecoders(document.json)
  const read = resourceReader(selected, paths, signal)
  const chunk: BinaryChunk = {
    parts: [],
    byteLength: 0,
    limit: Math.min(maxBytes, MAX_GLB_BYTES),
  }
  const mappings = mergeBuffers(document.buffers, read, chunk)
  const views = mergeViews(document.bufferViews, mappings)
  const packedImages = await embedImages(document.images, {
    json: document.json,
    sourceViews: views.length,
    views,
    read,
    chunk,
    signal,
  })
  signal?.throwIfAborted()
  const output: JsonObject = {
    ...document.json,
    buffers: [{ byteLength: chunk.byteLength }],
  }
  if (views.length > 0) output.bufferViews = views
  if (packedImages.length > 0) output.images = packedImages
  return { file: encodeGlb(output, chunk, source), buffers, images }
}
