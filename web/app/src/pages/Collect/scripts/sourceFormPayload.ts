/**
 * @fileoverview 数据源表单的校验与请求体组装。纯函数，不认识任何控件。
 *
 * ⚠ 口令三态必须一路带到请求体：不填 = 整个字段都不带（不动）、填了 = 改成新的、
 * 勾「清空」= 显式 `null`。合成两态的话，每次改端点都会顺手把口令抹掉。
 * ⚠ 新建时 `null` 一律省略成 `undefined`：三态只在编辑时才有意义，新建时发一个
 * 显式 null 会被后端当成「明确要求置空」。
 */
import { COLLECT_MIN_INTERVAL_MS } from '@dt/contracts'
import type {
  CollectProtocol,
  CollectSourceCreateInput,
  CollectSourceUpdateInput,
} from '@dt/contracts'

import {
  mergeOptions,
  normalizeFingerprint,
  SECURE_MODE,
  SECURE_POLICY,
} from './sourceFormOptions'
import {
  validateHttpAuth,
  validateHttpEndpoint,
  validateHttpOptions,
} from './httpSourceOptions'
import { validateModbusOptions } from './modbusOptions'
import { validateS7Endpoint, validateS7Options } from './s7Options'

/** 编码只能用字母数字与 . _ -，且以字母或数字开头。它是数据源的身份。 */
const CODE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

/** 表单此刻的原始取值，与控件一一对应。 */
export interface SourceFormValues {
  protocol: CollectProtocol
  name: string
  code: string
  description: string
  endpoint: string
  securityMode: string
  securityPolicy: string
  serverCertificateSha256: string
  certificateDer?: string | undefined
  readMode: 'poll' | 'subscribe'
  /** 输入框清空时是 NaN，校验当成没填。 */
  pollIntervalMs: number
  username: string
  /** 空串 = 这次不改口令。 */
  credential: string
  /** 勾上表示把已存的口令删掉。 */
  isCredentialCleared: boolean
  isEnabled: boolean
  extraOptions: Record<string, string>
  hasCredential?: boolean
}

/**
 * 校验一遍，返回第一条不合格的原因；都合格给 null。
 * @param values 表单取值
 * @param isEdit 编辑态（编码不可改，因此不校验）
 */
export function validateSourceForm(
  values: SourceFormValues,
  isEdit: boolean,
): string | null {
  if (values.name.trim() === '') return '请填写名称'
  if (!isEdit && !CODE_PATTERN.test(values.code.trim()))
    return '编码只能用字母、数字与 . _ -，且以字母或数字开头'
  if (values.endpoint.trim() === '') return '请填写 Endpoint 地址'
  return (
    validateSecurity(values) ??
    validateEndpoint(values.endpoint, values.protocol) ??
    validateHttpForm(values, isEdit) ??
    (values.protocol === 'modbus_tcp'
      ? validateModbusOptions(values.extraOptions)
      : values.protocol === 's7'
        ? validateS7Options(values.extraOptions)
        : null) ??
    validatePollInterval(values)
  )
}

function validateHttpForm(
  values: SourceFormValues,
  isEdit: boolean,
): string | null {
  if (values.protocol !== 'http') return null
  return (
    validateHttpOptions(values.extraOptions) ??
    validateHttpAuth(
      values.extraOptions,
      values.username,
      !values.isCredentialCleared &&
        (values.credential !== '' || (isEdit && values.hasCredential === true)),
    )
  )
}

function validateSecurity(values: SourceFormValues): string | null {
  if (values.protocol !== 'opcua') return null
  if (values.securityMode === 'None' && values.securityPolicy === 'None')
    return null
  if (!isSecureOpcua(values))
    return '安全模式和策略须同时为 None，或使用 Basic256Sha256 + SignAndEncrypt'
  if (
    !/^[0-9a-f]{64}$/.test(normalizeFingerprint(values.serverCertificateSha256))
  )
    return '请填写服务端证书的 SHA-256 指纹（64 位十六进制）'
  return null
}

function isSecureOpcua(values: SourceFormValues): boolean {
  return (
    values.protocol === 'opcua' &&
    values.securityMode === SECURE_MODE &&
    values.securityPolicy === SECURE_POLICY
  )
}

function isPollingMode(values: SourceFormValues): boolean {
  return values.protocol !== 'opcua' || values.readMode === 'poll'
}

function validatePollInterval(values: SourceFormValues): string | null {
  if (!isPollingMode(values)) return null
  if (!Number.isFinite(values.pollIntervalMs)) return '请填写轮询周期'
  if (values.pollIntervalMs < COLLECT_MIN_INTERVAL_MS)
    return `轮询周期不能小于 ${COLLECT_MIN_INTERVAL_MS} 毫秒`
  if (values.protocol !== 'opcua' && values.pollIntervalMs < 1000) {
    const label =
      values.protocol === 'http'
        ? 'HTTP'
        : values.protocol === 's7'
          ? '西门子 S7'
          : 'Modbus TCP'
    return `${label} 的轮询周期不能小于 1000 毫秒`
  }
  return null
}

/** 空白当成没填。 */
function trimmed(value: string): string | null {
  return value.trim() === '' ? null : value.trim()
}

function shared(values: SourceFormValues) {
  const options =
    values.protocol === 'opcua'
      ? mergeOptions(
          values.extraOptions,
          values.securityMode,
          values.securityPolicy,
          values.serverCertificateSha256,
          values.certificateDer,
        )
      : values.extraOptions
  return {
    name: values.name.trim(),
    description: trimmed(values.description),
    endpoint: values.endpoint.trim(),
    username:
      isSecureOpcua(values) ||
      values.protocol === 's7' ||
      (values.protocol === 'http' &&
        !['basic', 'digest', 'oauth2_client_credentials'].includes(
          values.extraOptions['auth_type'] ?? 'none',
        ))
        ? null
        : trimmed(values.username),
    options_json: options,
    read_mode:
      values.protocol === 'http' || values.protocol === 's7'
        ? 'poll'
        : values.readMode,
    poll_interval_ms:
      isPollingMode(values) ||
      (Number.isFinite(values.pollIntervalMs) &&
        values.pollIntervalMs >= COLLECT_MIN_INTERVAL_MS)
        ? values.pollIntervalMs
        : 1000,
    is_enabled: values.isEnabled,
  }
}

/**
 * 新建请求体。
 * @param values 表单取值
 */
export function toCreateInput(
  values: SourceFormValues,
): CollectSourceCreateInput {
  const base = shared(values)
  return {
    ...base,
    code: values.code.trim(),
    protocol: values.protocol,
    description: base.description ?? undefined,
    username: base.username ?? undefined,
    credential:
      isSecureOpcua(values) ||
      values.protocol === 's7' ||
      values.credential === '' ||
      (values.protocol === 'http' &&
        (values.extraOptions['auth_type'] ?? 'none') === 'none')
        ? undefined
        : values.credential,
  }
}

/**
 * 更新请求体。口令不动时整个字段都不出现。
 * @param values 表单取值
 */
export function toUpdateInput(
  values: SourceFormValues,
): CollectSourceUpdateInput {
  if (
    isSecureOpcua(values) ||
    values.protocol === 's7' ||
    (values.protocol === 'http' &&
      (values.extraOptions['auth_type'] ?? 'none') === 'none')
  )
    return { ...shared(values), credential: null }
  if (values.isCredentialCleared) return { ...shared(values), credential: null }
  if (values.credential !== '')
    return { ...shared(values), credential: values.credential }
  return shared(values)
}

function validateEndpoint(
  value: string,
  protocol: CollectProtocol,
): string | null {
  if (protocol === 's7') return validateS7Endpoint(value)
  try {
    const endpoint = new URL(value.trim())
    if (protocol === 'http') return validateHttpEndpoint(endpoint)
    const expected = protocol === 'opcua' ? 'opc.tcp:' : 'modbus.tcp:'
    if (
      endpoint.protocol !== expected ||
      !endpoint.hostname ||
      endpoint.username ||
      endpoint.password
    )
      return protocol === 'opcua'
        ? '请填写 opc.tcp://主机:端口 格式的地址，账户和口令在下方填写'
        : '请填写 modbus.tcp://主机:端口 格式的地址'
  } catch {
    return 'Endpoint 地址格式不正确'
  }
  return null
}
