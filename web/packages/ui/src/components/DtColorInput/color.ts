/** @fileoverview 颜色规格解析与规范化工具函数。 */

const MAX_VAR_HOPS = 8 // CSS 变量解析的最大跳数

// 常用设计令牌对应的中文语义名称
const TOKEN_LABELS: Readonly<Record<string, string>> = {
  '--accent-primary': '主题强调色',
  '--accent-secondary': '辅助强调色',
  '--accent-on-surface': '强调文字色',
  '--surface-base': '画布底色',
  '--surface-panel': '面板底色',
  '--surface-raised': '浮层底色',
  '--surface-sunken': '凹槽底色',
  '--border-default': '默认边框色',
  '--border-subtle': '弱边框色',
  '--text-primary': '主文字色',
  '--text-secondary': '次文字色',
  '--state-success': '成功色',
  '--state-warning': '警告色',
  '--state-danger': '危险色',
  '--state-info': '信息色',
}

/**
 * 将十六进制颜色字符串规范化为小写六位格式。
 * @param raw 原始颜色文本
 */
export function expandHex(raw: string): string | null {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i
    .exec(raw.trim())?.[1]
    ?.toLowerCase()
  if (hex === undefined) return null
  if (hex.length === 6) return `#${hex}`
  return `#${[...hex].map((digit) => `${digit}${digit}`).join('')}`
}

/**
 * 将单个色道数值格式化为两位十六进制字符串。
 * @param value 色道数值
 */
function toByte(value: number): string {
  return Math.min(255, Math.max(0, Math.round(value)))
    .toString(16)
    .padStart(2, '0')
}

/**
 * 将函数式颜色字符串转换为六位十六进制格式。
 * @param raw 原始颜色文本
 */
export function rgbToHex(raw: string): string | null {
  const trimmed = raw.trim()
  const srgb =
    /^color\(\s*srgb\s+(-?(?:\d+\.?\d*|\.\d+))\s+(-?(?:\d+\.?\d*|\.\d+))\s+(-?(?:\d+\.?\d*|\.\d+))(?:\s*\/\s*[^)]+)?\s*\)$/i.exec(
      trimmed,
    )
  if (srgb !== null) {
    const channels = srgb.slice(1, 4).map((part) => Number(part) * 255)
    if (channels.some((value) => !Number.isFinite(value))) return null
    return `#${channels.map(toByte).join('')}`
  }
  const match =
    /^rgba?\(\s*(-?(?:\d+\.?\d*|\.\d+))(%?)[\s,]+(-?(?:\d+\.?\d*|\.\d+))(%?)[\s,]+(-?(?:\d+\.?\d*|\.\d+))(%?)(?:\s*[,/]\s*[^)]+)?\s*\)$/i.exec(
      trimmed,
    )
  if (match === null) return null
  const pairs: readonly [string | undefined, string | undefined][] = [
    [match[1], match[2]],
    [match[3], match[4]],
    [match[5], match[6]],
  ]
  const hasPercent = pairs.some(([, unit]) => unit === '%')
  const allPercent = pairs.every(([, unit]) => unit === '%')
  if (hasPercent && !allPercent) return null
  const channels = pairs.map(([part, unit]) => {
    const numeric = Number(part)
    return unit === '%' ? (numeric / 100) * 255 : numeric
  })
  if (channels.some((value) => !Number.isFinite(value))) return null
  return `#${channels.map(toByte).join('')}`
}

/**
 * 为主题变量或混合色表达式生成可读的中文标签。
 * @param raw 原始颜色规格
 */
export function describeColorSpec(raw: string): string | null {
  const value = raw.trim()
  if (value === '') return null
  const tokenMatch = /^var\(\s*(--[\w-]+)\s*\)$/.exec(value)
  if (tokenMatch?.[1] !== undefined) {
    const token = tokenMatch[1]
    return TOKEN_LABELS[token] ?? `变量 ${token.slice(2)}`
  }
  if (!/^color-mix\(/i.test(value)) return null
  const mixToken = /var\(\s*(--[\w-]+)\s*\)(?:\s+(\d+(?:\.\d+)?)%)?/i.exec(
    value,
  )
  if (mixToken?.[1] === undefined) return '主题混合色'
  const token = mixToken[1]
  const label = TOKEN_LABELS[token] ?? `变量 ${token.slice(2)}`
  const percent = mixToken[2]
  return percent === undefined ? label : `${label} · ${percent}%`
}

/**
 * 将颜色规格转换为可直接应用的样式颜色值。
 * @param spec 原始颜色规格
 */
export function toCssColor(spec: string | undefined | null): string {
  const value = (spec ?? '').trim()
  if (value === '') return 'transparent'
  return value.startsWith('--') ? `var(${value})` : value
}

/**
 * 借助宿主元素解析命名颜色的十六进制值。
 * @param value 命名颜色文本
 * @param host 计算样式所在的宿主元素
 */
function probeNamedColor(value: string, host: HTMLElement): string | null {
  const probe = document.createElement('span')
  probe.style.color = value
  if (probe.style.color === '') return null
  probe.style.position = 'absolute'
  probe.style.visibility = 'hidden'
  host.appendChild(probe)
  const computed = getComputedStyle(probe).color
  probe.remove()
  return rgbToHex(computed)
}

/**
 * 在跳数限制内递归解析颜色规格为十六进制值。
 * @param raw 原始颜色规格
 * @param host 读取变量值的宿主元素
 * @param hops 剩余允许解析的跳数
 */
function resolve(
  raw: string,
  host: HTMLElement | null,
  hops: number,
): string | null {
  const value = raw.trim()
  if (value === '') return null
  const direct = expandHex(value) ?? rgbToHex(value)
  if (direct !== null) return direct
  if (host === null) return null

  const token = /^(?:var\(\s*)?(--[\w-]+)/.exec(value)?.[1]
  if (token === undefined) return probeNamedColor(value, host)
  if (hops <= 0) return null
  return resolve(getComputedStyle(host).getPropertyValue(token), host, hops - 1)
}

/**
 * 将任意受支持的颜色规格解析为六位十六进制值。
 * @param raw 原始颜色规格
 * @param host 提供变量作用域的宿主元素
 */
export function resolveColorToHex(
  raw: string,
  host: HTMLElement | null,
): string | null {
  return resolve(raw, host, MAX_VAR_HOPS)
}
