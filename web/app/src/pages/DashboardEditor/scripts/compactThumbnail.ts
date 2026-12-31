/**
 * @fileoverview 大屏列表缩略图压缩工具，确保预览截图满足体积预算并保持清晰可读。
 */
const MAX_URL_LENGTH = 98_000 // 缩略图数据地址最大长度预算

/**
 * 将超出预算的预览截图逐档压缩为更小的图片数据地址。
 * @param source 原始预览首帧图片地址
 */
export async function compactThumbnail(source: string): Promise<string> {
  if (source.length <= MAX_URL_LENGTH) return source
  const image = new Image()
  image.src = source
  await image.decode()
  const canvas = document.createElement('canvas')
  const context = canvas.getContext('2d')
  if (!context) return source
  let best = source
  for (const scale of [1, 0.85, 0.7, 0.5]) {
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    for (const quality of [0.92, 0.83, 0.72]) {
      const next = canvas.toDataURL('image/webp', quality)
      if (next.startsWith('data:image/') && next.length < best.length)
        best = next
      if (best.length <= MAX_URL_LENGTH) return best
    }
  }
  return best
}
