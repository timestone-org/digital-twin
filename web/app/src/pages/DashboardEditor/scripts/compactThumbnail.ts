/** @fileoverview 大屏卡片仅保存缩略图。完整预览仍从文档与原始素材渲染。 */
const MAX_URL_LENGTH = 98_000
/** 对超出列表预算的截图逐档压缩，保留文字和细线。
 * @param source 预览首帧 PNG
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
