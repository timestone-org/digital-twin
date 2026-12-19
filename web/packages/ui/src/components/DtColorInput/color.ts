/**
 * @fileoverview 颜色取值解析：DtColorInput 的单一口径。
 *
 * 裸 `--x` 与 `var(--x)` 双向接受——只认一种时用户在不同面板要记两套写法，
 * 而写错的那种不报错、只是静默失效。
 */

// token 解析的跳数上限
const MAX_VAR_HOPS = 8

/** 常用设计令牌的语义中文名，避免把裸 `var(--...)` / `color-mix(...)` 甩给普通组态用户。 */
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
 * `#rgb` / `#rrggbb` 规范化成小写 `#rrggbb`；不是 hex 返回 null。
 * @param raw 原始文本
 */
export function expandHex(raw: string): string | null {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i
    .exec(raw.trim())?.[1]
    ?.toLowerCase()
  if (hex === undefined) return null
  if (hex.length === 6) return `#${hex}`
  return `#${[...hex].map((digit) => `${digit}${digit}`).join('')}`
}

function toByte(value: number): string {
  return Math.min(255, Math.max(0, Math.round(value)))
    .toString(16)
    .padStart(2, '0')
}

/**
 * `rgb()` / `rgba()` 或 CSS Color 4 `color(srgb r g b ...)` 转 `#rrggbb`。
 * 现代浏览器对 `color-mix(in srgb, ...)` 的计算值返回 `color(srgb 0..1)`，
 * 不兼容它会导致原生取色器永远退回 `#000000`。
 * @param raw 原始文本，逗号与空格两种分隔都认（getComputedStyle 两种都会给）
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
 * 为主题变量或 `color-mix(...)` 表达式生成可读语义标签；普通色值（hex / rgb / 空）返回 null。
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
 * 颜色规格转成能直接喂给 CSS 的表达式；裸 token 补成 `var(...)`。
 * @param spec 原始颜色规格，空值渲染成透明
 */
export function toCssColor(spec: string | undefined | null): string {
  const value = (spec ?? '').trim()
  if (value === '') return 'transparent'
  return value.startsWith('--') ? `var(${value})` : value
}

/** 颜色名靠浏览器算：塞一个探针进宿主，读它的计算色。 */
function probeNamedColor(value: string, host: HTMLElement): string | null {
  const probe = document.createElement('span')
  probe.style.color = value
  // ⚠ 无效色值会被 CSS 引擎丢弃，style.color 保持空串；直接读 getComputedStyle
  // 会拿到宿主继承文字色，冒充有效颜色
  if (probe.style.color === '') return null
  probe.style.position = 'absolute'
  probe.style.visibility = 'hidden'
  host.appendChild(probe)
  const computed = getComputedStyle(probe).color
  probe.remove()
  return rgbToHex(computed)
}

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
  // ⚠ 自引用的 token（`--a: var(--a)`）在部分环境里原样返回，不限跳数就是死循环
  if (hops <= 0) return null
  return resolve(getComputedStyle(host).getPropertyValue(token), host, hops - 1)
}

/**
 * 任意 CSS 颜色解析成 `#rrggbb`，供原生取色器当初值；解析不出返回 null。
 * @param raw hex / rgb() / 颜色名 / `--token` / `var(--token)`
 * @param host 读 CSS 变量级联的宿主；为 null 时 token 与颜色名两条路都走不通
 */
export function resolveColorToHex(
  raw: string,
  host: HTMLElement | null,
): string | null {
  return resolve(raw, host, MAX_VAR_HOPS)
}
