/** @fileoverview 数据源表单校验以及创建与更新请求体的构建。 */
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

const CODE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/ // 数据源编码合法格式模式

/** 数据源表单当前输入值集合。 */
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
  /** 轮询周期（毫秒）。 */
  pollIntervalMs: number
  username: string
  /** 新填写的口令；为空表示不修改。 */
  credential: string
  /** 是否清除已保存的口令。 */
  isCredentialCleared: boolean
  isEnabled: boolean
  extraOptions: Record<string, string>
  hasCredential?: boolean
}

/**
 * 校验数据源表单并返回首个不合法原因。
 * @param values 表单当前取值
 * @param isEdit 是否处于编辑模式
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

/**
 * 校验 HTTP 协议数据源选项与鉴权配置。
 * @param values 表单取值
 * @param isEdit 是否处于编辑模式
 */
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

/**
 * 校验 OPC UA 安全模式、策略与证书指纹。
 * @param values 表单取值
 */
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

/**
 * 判断表单是否配置为加密 OPC UA 连接。
 * @param values 表单取值
 */
function isSecureOpcua(values: SourceFormValues): boolean {
  return (
    values.protocol === 'opcua' &&
    values.securityMode === SECURE_MODE &&
    values.securityPolicy === SECURE_POLICY
  )
}

/**
 * 判断当前配置是否按轮询模式工作。
 * @param values 表单取值
 */
function isPollingMode(values: SourceFormValues): boolean {
  return values.protocol !== 'opcua' || values.readMode === 'poll'
}

/**
 * 校验轮询周期取值是否满足协议下限。
 * @param values 表单取值
 */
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

/**
 * 去除字符串首尾空白，空白串返回 null。
 * @param value 原始文本
 */
function trimmed(value: string): string | null {
  return value.trim() === '' ? null : value.trim()
}

/**
 * 提取创建与更新共用的数据源请求字段。
 * @param values 表单取值
 */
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
 * 构建创建数据源的请求体。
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
 * 构建更新数据源的请求体，保留口令的三态语义。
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

/**
 * 按协议校验数据源端点地址格式。
 * @param value 端点地址字符串
 * @param protocol 采集协议类型
 */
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
