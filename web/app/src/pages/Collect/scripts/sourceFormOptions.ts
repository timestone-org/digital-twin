/**
 * @fileoverview 数据源表单的选项常量与 options_json 的拆合。
 */
import type { DtSelectOption } from '@dt/contracts'

export const READ_MODES: readonly DtSelectOption[] = [
  { value: 'subscribe', label: '订阅（推荐）' },
  { value: 'poll', label: '轮询' },
]

/** 与 OPC UA 规范对齐的安全选项；取值原样进 options_json。 */
export const SECURE_MODE = 'SignAndEncrypt'
export const SECURE_POLICY = 'Basic256Sha256'

export const SECURITY_MODES: readonly DtSelectOption[] = [
  'None',
  'Sign',
  SECURE_MODE,
].map((value) => ({
  value,
  label: value === 'Sign' ? 'Sign（暂不支持）' : value,
  disabled: value === 'Sign',
}))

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

/** 由表单专用控件接管的连接参数。 */
const FINGERPRINT_KEY = 'server_certificate_sha256'
const CERTIFICATE_KEY = 'server_certificate_der'
const MANAGED_OPTION_KEYS = [
  'security_mode',
  'security_policy',
  FINGERPRINT_KEY,
  CERTIFICATE_KEY,
] as const

export interface SplitOptions {
  mode: string
  policy: string
  fingerprint: string
  certificateDer: string | undefined
  rest: Record<string, string>
}

/**
 * 拆出表单专用控件所用的连接参数。
 * @param all 库里的完整 options_json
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
 * 合并回完整的 options_json。
 * @param rest 其余键值
 * @param mode 安全模式
 * @param policy 安全策略
 * @param fingerprint 服务端证书指纹
 * @param certificateDer 已核验的公开证书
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

/** 去除证书查看工具添加的冒号分隔符。@param value 证书指纹 */
export function normalizeFingerprint(value: string): string {
  return value.trim().replaceAll(':', '').toLowerCase()
}
