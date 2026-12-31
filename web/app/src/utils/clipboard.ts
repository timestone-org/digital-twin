/** @fileoverview 将指定文本复制到系统剪贴板的工具函数。 */

/**
 * 通过隐藏选区方式将文本复制到剪贴板。
 * @param text 待复制的文本内容
 */
function copyBySelection(text: string): boolean {
  const holder = document.createElement('textarea')
  holder.value = text
  holder.setAttribute('aria-hidden', 'true')
  holder.style.position = 'fixed'
  holder.style.opacity = '0'
  document.body.appendChild(holder)
  holder.select()
  try {
    return document.execCommand('copy')
  } catch {
    return false
  } finally {
    document.body.removeChild(holder)
  }
}

/**
 * 复制指定文本到剪贴板并返回是否成功。
 * @param text 待复制的文本内容
 */
export async function copyText(text: string): Promise<boolean> {
  const api: Clipboard | undefined = navigator.clipboard
  if (api !== undefined) {
    try {
      await api.writeText(text)
      return true
      // eslint-disable-next-line no-empty
    } catch {}
  }
  return copyBySelection(text)
}
