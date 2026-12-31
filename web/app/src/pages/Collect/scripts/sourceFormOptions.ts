/** @fileoverview 数据源表单选项定义与连接参数的拆分合并。 */
import type { DtSelectOption } from '@dt/contracts'

// 数据源读取模式选项
export const READ_MODES: readonly DtSelectOption[] = [
  { value: 'subscribe', label: '订阅（推荐）' },
  { value: 'poll', label: '轮询' },
]

export const SECURE_MODE = 'SignAndEncrypt' // 支持的安全通信模式值
export const SECURE_POLICY = 'Basic256Sha256' // 支持的安全通信策略值

// OPC UA 安全模式选项
export const SECURITY_MODES: readonly DtSelectOption[] = [
  'None',
  'Sign',
  SECURE_MODE,
].map((value) => ({
  value,
  label: value === 'Sign' ? 'Sign（暂不支持）' : value,
  disabled: value === 'Sign',
}))

// OPC UA 安全策略选项
export const SECURITY_POLICIES: readonly DtSelectOption[] = [
  'None',
  'Basic128Rsa15',
  'Basic256',
  SECURE_POLICY,
  'Aes128_Sha256_RsaOaep',
  'Aes256_Sha256_RsaPss',
].map((value) => ({
  value,
  label:
    value === 'None' || value === SECURE_POLICY
      ? value
      : `${value}（暂不支持）`,
  disabled: value !== 'None' && value !== SECURE_POLICY,
}))

const FINGERPRINT_KEY = 'server_certificate_sha256' // 服务端证书指纹键名
const CERTIFICATE_KEY = 'server_certificate_der' // 服务端公开证书键名
// 由表单专用控件接管的连接参数键名
const MANAGED_OPTION_KEYS = [
  'security_mode',
  'security_policy',
  FINGERPRINT_KEY,
  CERTIFICATE_KEY,
] as const

/** 拆分后的安全连接参数与其余扩展参数。 */
export interface SplitOptions {
  mode: string
  policy: string
  fingerprint: string
  certificateDer: string | undefined
  rest: Record<string, string>
}

/**
 * 从完整连接参数中拆出表单专用控件接管的字段。
 * @param all 数据源完整连接参数
 */
export function splitOptions(all: Record<string, string>): SplitOptions {
  const rest: Record<string, string> = {}
  for (const [key, value] of Object.entries(all)) {
    if (!MANAGED_OPTION_KEYS.some((managed) => managed === key)) {
      rest[key] = value
    }
  }
  return {
    mode: all['security_mode'] ?? 'None',
    policy: all['security_policy'] ?? 'None',
    fingerprint: all[FINGERPRINT_KEY] ?? '',
    certificateDer: all[CERTIFICATE_KEY],
    rest,
  }
}

/**
 * 将安全控件字段与扩展参数合并为完整连接参数对象。
 * @param rest 其余扩展参数
 * @param mode 安全模式
 * @param policy 安全策略
 * @param fingerprint 服务端证书指纹
 * @param certificateDer 可选的服务端公开证书
 */
export function mergeOptions(
  rest: Record<string, string>,
  mode: string,
  policy: string,
  fingerprint: string,
  certificateDer?: string,
): Record<string, string> {
  const options = {
    ...splitOptions(rest).rest,
    security_mode: mode,
    security_policy: policy,
  }
  if (mode === SECURE_MODE && policy === SECURE_POLICY)
    return {
      ...options,
      [FINGERPRINT_KEY]: normalizeFingerprint(fingerprint),
      ...(certificateDer === undefined
        ? {}
        : { [CERTIFICATE_KEY]: certificateDer }),
    }
  return options
}

/**
 * 规范化证书指纹文本。
 * @param value 原始指纹字符串
 */
export function normalizeFingerprint(value: string): string {
  return value.trim().replaceAll(':', '').toLowerCase()
}
