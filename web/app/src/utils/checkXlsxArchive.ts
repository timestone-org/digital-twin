/** @fileoverview 工作簿文件解析前的体积与完整性校验工具。 */
export const MAX_XLSX_FILE_BYTES = 5_000_000 // 允许的最大文件字节数
const MAX_ENTRY = 10_000_000 // 单个压缩条目最大解压字节数
const MAX_INFLATED = 40_000_000 // 归档全部条目最大总解压字节数

/** 抛出工作簿校验失败错误。 */
function invalid(): never {
  throw new Error('Excel 文件内容过大、加密或损坏，请使用精简的 .xlsx 文件')
}

/**
 * 校验并返回单个归档条目的解压字节数。
 * @param bytes 压缩后的条目字节数据
 * @param method 条目使用的压缩方式标识
 */
async function inflatedSize(
  bytes: Uint8Array<ArrayBuffer>,
  method: number,
): Promise<number> {
  if (method === 0) return bytes.length
  if (method !== 8) return invalid()
  const reader = new Blob([bytes])
    .stream()
    .pipeThrough(new DecompressionStream('deflate-raw'))
    .getReader()
  let total = 0
  try {
    for (;;) {
      const next = await reader.read()
      if (next.done) return total
      total += next.value.length
      if (total > MAX_ENTRY) return invalid()
    }
  } catch {
    return invalid()
  } finally {
    await reader.cancel()
  }
}

/**
 * 定位归档中央目录结束记录的字节偏移。
 * @param data 归档文件的字节视图
 */
function directory(data: DataView): number {
  if (data.byteLength > MAX_XLSX_FILE_BYTES || data.byteLength < 22)
    return invalid()
  for (
    let offset = data.byteLength - 22;
    offset >= Math.max(0, data.byteLength - 65557);
    offset--
  ) {
    if (
      data.getUint32(offset, true) === 0x06054b50 &&
      offset + 22 + data.getUint16(offset + 20, true) === data.byteLength
    )
      return offset
  }
  return invalid()
}

/**
 * 校验单个归档目录条目并返回下一条偏移与解压长度。
 * @param data 归档文件的字节视图
 * @param offset 当前条目在目录中的起始偏移
 * @param start 中央目录起始偏移
 */
async function checkEntry(
  data: DataView,
  offset: number,
  start: number,
): Promise<{ next: number; length: number }> {
  if (
    offset + 46 > data.byteLength ||
    data.getUint32(offset, true) !== 0x02014b50
  )
    return invalid()
  const flags = data.getUint16(offset + 8, true)
  const compressed = data.getUint32(offset + 20, true)
  const length = data.getUint32(offset + 24, true)
  const local = data.getUint32(offset + 42, true)
  if (flags & 1 || length > MAX_ENTRY || local + 30 + compressed > start)
    return invalid()
  if (data.getUint32(local, true) !== 0x04034b50) return invalid()
  const body =
    local +
    30 +
    data.getUint16(local + 26, true) +
    data.getUint16(local + 28, true)
  if (body + compressed > start) return invalid()
  const bytes = new Uint8Array(compressed)
  bytes.set(new Uint8Array(data.buffer, body, compressed))
  if ((await inflatedSize(bytes, data.getUint16(offset + 10, true))) !== length)
    return invalid()
  const next =
    offset +
    46 +
    data.getUint16(offset + 28, true) +
    data.getUint16(offset + 30, true) +
    data.getUint16(offset + 32, true)
  return { next, length }
}

/**
 * 校验工作簿归档文件的结构完整性与解压体积上限。
 * @param buffer 待校验的工作簿文件二进制缓冲
 */
export async function checkXlsxArchive(buffer: ArrayBuffer): Promise<void> {
  const data = new DataView(buffer)
  const end = directory(data)
  const count = data.getUint16(end + 10, true)
  const size = data.getUint32(end + 12, true)
  const start = data.getUint32(end + 16, true)
  if (
    count > 500 ||
    start + size > end ||
    data.getUint16(end + 4, true) ||
    data.getUint16(end + 6, true)
  )
    return invalid()
  let offset = start,
    total = 0
  for (let index = 0; index < count; index++) {
    const entry = await checkEntry(data, offset, start)
    total += entry.length
    if (total > MAX_INFLATED) return invalid()
    offset = entry.next
  }
  if (offset !== start + size) return invalid()
}
