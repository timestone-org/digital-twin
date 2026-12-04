/** @fileoverview 用已选择的本地资源将 glTF 2.0 打包成独立 GLB。 */
import { formatSize } from '@/utils/filesize'

export const MAX_GLTF_JSON_BYTES = 32 * 1024 * 1024
const MAX_GLB_BYTES = 0xffffffff
const GLB_MAGIC = 0x46546c67
const GLB_VERSION = 2
const JSON_CHUNK = 0x4e4f534a
const BIN_CHUNK = 0x004e4942
const GLB_JSON_HEADER_BYTES = 20
const CHUNK_HEADER_BYTES = 8
const JSON_SPACE = 0x20
const ALIGNMENT = 4
const MESHOPT = ['EXT_meshopt_compression', 'KHR_meshopt_compression']
const UNAVAILABLE_DECODERS = [...MESHOPT, 'KHR_texture_basisu']

type JsonObject = Record<string, unknown>

export interface GltfPackage {
  file: File
  /** 已打包的本地外置缓冲和贴图引用数。 */
  buffers: number
  images: number
}

interface GltfDocument {
  json: JsonObject
  buffers: JsonObject[]
  bufferViews: JsonObject[]
  images: JsonObject[]
}

interface BinaryChunk {
  parts: BlobPart[]
  byteLength: number
  limit: number
}

interface BufferMapping {
  offset: number
  byteLength: number
}

type ReadResource = (uri: string) => Blob

/** 将 JSON 值收窄为可读取字段的对象。 */
function object(value: unknown, label: string): JsonObject {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${label}的数据格式不正确。`)
  }
  return { ...value }
}

function objectList(value: unknown, label: string): JsonObject[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new Error(`${label}必须是列表。`)
  return value.map((item, i) => object(item, `${label}第 ${i + 1} 项`))
}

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

function uriOf(item: JsonObject): string | undefined {
  const uri = item.uri
  if (uri === undefined) return undefined
  if (typeof uri !== 'string' || uri.trim() === '') {
    throw new Error('glTF 资源地址无效。')
  }
  return uri
}

function isDataUri(uri: string): boolean {
  return uri.slice(0, 5).toLowerCase() === 'data:'
}

function localCount(items: readonly JsonObject[]): number {
  return items.filter((item) => {
    const uri = uriOf(item)
    return uri !== undefined && !isDataUri(uri)
  }).length
}

function selectedPath(file: File): string {
  return file.webkitRelativePath || file.name
}

/** 将 URI 的一段解码为本地文件名，保持路径分隔符含义。 */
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

function paddingOf(size: number): number {
  return (ALIGNMENT - (size % ALIGNMENT)) % ALIGNMENT
}

function checkSize(size: number, limit: number): void {
  if (size > limit)
    throw new Error(`打包后将超过 ${formatSize(limit)} 的上传上限。`)
}

function appendBytes(chunk: BinaryChunk, blob: Blob): number {
  const padding = paddingOf(chunk.byteLength)
  const offset = chunk.byteLength + padding
  checkSize(offset + blob.size, chunk.limit)
  if (padding !== 0) chunk.parts.push(new Uint8Array(padding))
  chunk.parts.push(blob)
  chunk.byteLength = offset + blob.size
  return offset
}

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

function rebaseExtensions(
  value: unknown,
  mappings: readonly BufferMapping[],
): JsonObject {
  const extensions = object(value, '缓冲区视图扩展')
  // Meshopt 的压缩数据有独立的缓冲区索引和偏移。
  for (const name of MESHOPT) {
    if (extensions[name] !== undefined) {
      extensions[name] = rebaseView(object(extensions[name], name), mappings)
    }
  }
  return extensions
}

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

function extensionListed(value: unknown, name: string): boolean {
  return Array.isArray(value) && value.includes(name)
}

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
const IMAGE_HEADER_BYTES = 12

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

interface ImagePacking {
  json: JsonObject
  sourceViews: number
  views: JsonObject[]
  read: ReadResource
  chunk: BinaryChunk
  signal: AbortSignal | undefined
}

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

async function embedImages(
  images: readonly JsonObject[],
  packing: ImagePacking,
): Promise<JsonObject[]> {
  const embedded = []
  for (const image of images) embedded.push(await embedImage(image, packing))
  return embedded
}

function littleEndianWords(words: readonly number[]): ArrayBuffer {
  const array = new ArrayBuffer(words.length * ALIGNMENT)
  const view = new DataView(array)
  words.forEach((word, i) => view.setUint32(i * ALIGNMENT, word, true))
  return array
}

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

/** 使用已选文件打包模型。无外置资源时保留原 glTF 文件。 */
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
