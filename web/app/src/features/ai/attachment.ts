/** @fileoverview 附件的编码、分类、待发构造与发送前组装逻辑。 */
import type { AssistantParsedAttachment } from '@dt/contracts'

const CHUNK = 8192 // 分块转码字节数

const IMAGE_SUFFIXES = ['.png', '.jpg', '.jpeg', '.webp'] // 视为图片附件的文件名后缀列表

export const FALLBACK_ACCEPT = IMAGE_SUFFIXES.join(',') // 缺少服务端列表时的默认文件过滤值

/** 输入区待发送的附件对象。 */
export interface PendingAttachment {
  /** 原始文件名。 */
  name: string
  /** 面向用户的附件摘要信息。 */
  meta: string
  /** 文本类附件的正文内容。 */
  text: string
  /** 图片类附件的数据 URI。 */
  dataUri: string
}

/**
 * 判断待发附件是否为图片类附件。
 * @param one 待判断的附件
 */
export function isImage(one: PendingAttachment): boolean {
  return one.dataUri !== ''
}

/**
 * 生成文件选择器 accept 字符串；输入为空时使用默认列表。
 * @param suffixes 服务端下发的允许后缀列表
 */
export function acceptOf(suffixes: readonly string[]): string {
  return suffixes.length > 0 ? suffixes.join(',') : FALLBACK_ACCEPT
}

/**
 * 按文件名后缀判断文件是否应走图片附件流程。
 * @param name 原始文件名
 */
export function looksLikeImage(name: string): boolean {
  const lowered = name.toLowerCase()
  return IMAGE_SUFFIXES.some((one) => lowered.endsWith(one))
}

/**
 * 将文件编码为 base64 字符串。
 * @param file 待编码文件
 */
export async function toBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  const parts: string[] = []
  for (let start = 0; start < bytes.length; start += CHUNK) {
    parts.push(String.fromCharCode(...bytes.subarray(start, start + CHUNK)))
  }
  return btoa(parts.join(''))
}

/**
 * 将文本附件解析结果转换为待发附件。
 * @param name 原始文件名
 * @param parsed 服务端返回的解析结果
 */
export function toPending(
  name: string,
  parsed: AssistantParsedAttachment,
): PendingAttachment {
  return { name, meta: parsed.summary, text: parsed.text, dataUri: '' }
}

/**
 * 将图片文件与其 base64 编码转换为待发附件。
 * @param file 图片文件
 * @param base64 文件内容的 base64 编码
 */
export function toPendingImage(file: File, base64: string): PendingAttachment {
  const type = file.type === '' ? 'image/png' : file.type
  return {
    name: file.name,
    meta: '图片 · 仅本轮对话可见',
    text: '',
    dataUri: `data:${type};base64,${base64}`,
  }
}

/**
 * 将文本类附件正文追加到待发送消息末尾。
 * @param draft 用户输入的正文
 * @param attachments 待发送的附件列表
 */
export function withAttachments(
  draft: string,
  attachments: readonly PendingAttachment[],
): string {
  const parts = [draft.trim()]
  for (const one of attachments) {
    if (!isImage(one)) parts.push(`参考文件 ${one.name}：\n${one.text}`)
  }
  return parts.filter((part) => part !== '').join('\n\n')
}

/**
 * 从待发附件中提取图片数据 URI 列表。
 * @param attachments 待发送的附件列表
 */
export function imagesOf(attachments: readonly PendingAttachment[]): string[] {
  return attachments.filter(isImage).map((one) => one.dataUri)
}
