/** @fileoverview 客户端请求幂等键与本地节点标识生成工具。 */

const HEX_DIGITS = '0123456789abcdef' // 十六进制字符表

/** 生成用于写请求的幂等键。 */
export function newIdempotencyKey(): string {
  const random = Math.random().toString(36).slice(2)
  const more = Math.random().toString(36).slice(2)
  return `${Date.now().toString(36)}-${random}${more}`
}

/**
 * 生成指定长度的随机十六进制字符串。
 * @param length 输出字符串长度
 */
function randomHex(length: number): string {
  let out = ''
  for (let index = 0; index < length; index += 1) {
    out += HEX_DIGITS[Math.floor(Math.random() * HEX_DIGITS.length)] ?? '0'
  }
  return out
}

/** 生成用于尚未落库节点的客户端 UUIDv4 格式标识。 */
export function newClientUuid(): string {
  const variant = HEX_DIGITS[8 + Math.floor(Math.random() * 4)] ?? '8'
  const head = `${randomHex(8)}-${randomHex(4)}-4${randomHex(3)}`
  return `${head}-${variant}${randomHex(3)}-${randomHex(12)}`
}
