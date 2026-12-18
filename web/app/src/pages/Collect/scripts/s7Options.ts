/**
 * @fileoverview 西门子 S7 数据源型号预设、端点与连接参数校验，与后端
 * `collectwire.s7` 保持逐字同口径。
 */
import type { DtSelectOption } from '@dt/contracts'

export const S7_PLC_MODELS = [
  's7_1200',
  's7_1500',
  's7_300',
  's7_400',
  's7_200_smart',
  'custom',
] as const
export type S7PlcModel = (typeof S7_PLC_MODELS)[number]

export const S7_CONNECTION_MODES = ['rack_slot', 'tsap'] as const
export type S7ConnectionMode = (typeof S7_CONNECTION_MODES)[number]

export const S7_CONNECTION_TYPES = ['op', 'pg', 's7_basic'] as const
export type S7ConnectionType = (typeof S7_CONNECTION_TYPES)[number]

export interface S7ModelPreset {
  readonly value: S7PlcModel
  readonly label: string
  readonly connectionMode: S7ConnectionMode
  readonly rack: string
  readonly slot: string
  readonly localTsap: string
  readonly remoteTsap: string
  readonly connectionType: S7ConnectionType
  readonly maxPduBytes: string
  readonly hint: string
}

export const S7_MODEL_PRESETS: readonly S7ModelPreset[] = [
  {
    value: 's7_1200',
    label: '西门子 S7-1200（Rack 0 / Slot 1）',
    connectionMode: 'rack_slot',
    rack: '0',
    slot: '1',
    localTsap: '0100',
    remoteTsap: '0200',
    connectionType: 'op',
    maxPduBytes: '240',
    hint: '需在 TIA Portal 中取消目标 DB 块「优化的块访问」，并勾选 CPU 允许 PUT/GET 通信；若现场禁止修改 PLC 工程，可改用 OPC UA 采集。',
  },
  {
    value: 's7_1500',
    label: '西门子 S7-1500（Rack 0 / Slot 1）',
    connectionMode: 'rack_slot',
    rack: '0',
    slot: '1',
    localTsap: '0100',
    remoteTsap: '0200',
    connectionType: 'op',
    maxPduBytes: '480',
    hint: '需在 TIA Portal 中取消目标 DB 块「优化的块访问」，并勾选 CPU 允许 PUT/GET 通信；S7-1500 亦内置 OPC UA 服务端可供选择。',
  },
  {
    value: 's7_300',
    label: '西门子 S7-300（Rack 0 / Slot 2）',
    connectionMode: 'rack_slot',
    rack: '0',
    slot: '2',
    localTsap: '0100',
    remoteTsap: '0200',
    connectionType: 'op',
    maxPduBytes: '240',
    hint: 'S7-300 CPU 默认位于机架 0、槽位 2，原生支持绝对地址 DB 块直连。',
  },
  {
    value: 's7_400',
    label: '西门子 S7-400（Rack 0 / Slot 3）',
    connectionMode: 'rack_slot',
    rack: '0',
    slot: '3',
    localTsap: '0100',
    remoteTsap: '0200',
    connectionType: 'op',
    maxPduBytes: '480',
    hint: '请按硬件组态核对实际 CPU 槽号（常见为 2、3 或 4）。',
  },
  {
    value: 's7_200_smart',
    label: '西门子 S7-200 Smart（TSAP 模式）',
    connectionMode: 'tsap',
    rack: '0',
    slot: '1',
    localTsap: '0100',
    remoteTsap: '0200',
    connectionType: 'op',
    maxPduBytes: '240',
    hint: '默认使用 TSAP 0100 / 0200 握手；V 存储区点位可直接填写 V:偏移:类型（底层自动映射至 DB1）。',
  },
  {
    value: 'custom',
    label: '自定义 S7 / 兼容设备',
    connectionMode: 'rack_slot',
    rack: '0',
    slot: '1',
    localTsap: '0100',
    remoteTsap: '0200',
    connectionType: 'op',
    maxPduBytes: '240',
    hint: '适用于自定义机架/槽号、TSAP 或兼容 S7 协议的国产/第三方控制器。',
  },
] as const

export const S7_PLC_MODEL_OPTIONS: readonly DtSelectOption[] =
  S7_MODEL_PRESETS.map((preset) => ({
    value: preset.value,
    label: preset.label,
  }))

export const S7_CONNECTION_MODE_OPTIONS: readonly DtSelectOption[] = [
  { value: 'rack_slot', label: '机架 / 槽号（Rack & Slot）' },
  { value: 'tsap', label: '自定义 TSAP（S7-200 Smart）' },
]

export const S7_CONNECTION_TYPE_OPTIONS: readonly DtSelectOption[] = [
  { value: 'op', label: 'OP 操作面板（推荐，0x02）' },
  { value: 'pg', label: 'PG 编程器（0x01）' },
  { value: 's7_basic', label: 'S7 Basic（0x03）' },
]

const INTEGER_OPTIONS: Readonly<Record<string, readonly [number, number]>> = {
  rack: [0, 7],
  slot: [0, 31],
  max_pdu_bytes: [240, 960],
  max_gap_bytes: [0, 16],
  max_requests_per_cycle: [1, 16],
}

const KNOWN_KEYS = new Set<string>([
  'plc_model',
  'connection_mode',
  'rack',
  'slot',
  'local_tsap',
  'remote_tsap',
  'connection_type',
  'max_pdu_bytes',
  'max_gap_bytes',
  'max_requests_per_cycle',
])

const TSAP_PATTERN = /^[0-9a-fA-F]{4}$/
const IPV4_PATTERN =
  /^(?:(?:25[0-5]|2[0-4]\d|1?\d\d?)\.){3}(?:25[0-5]|2[0-4]\d|1?\d\d?)$/

/** 按机型返回预设的 S7 options_json。@param model PLC 型号 */
export function defaultS7Options(
  model: S7PlcModel = 's7_1200',
): Record<string, string> {
  const preset =
    S7_MODEL_PRESETS.find((item) => item.value === model) ?? S7_MODEL_PRESETS[0]
  if (preset === undefined) return {}
  return {
    plc_model: preset.value,
    connection_mode: preset.connectionMode,
    rack: preset.rack,
    slot: preset.slot,
    local_tsap: preset.localTsap,
    remote_tsap: preset.remoteTsap,
    connection_type: preset.connectionType,
    max_pdu_bytes: preset.maxPduBytes,
    max_gap_bytes: '0',
    max_requests_per_cycle: '4',
  }
}

/** 查找型号预设说明。@param model 型号键 */
export function s7ModelPreset(model: string | undefined): S7ModelPreset {
  const found = S7_MODEL_PRESETS.find((item) => item.value === model)
  if (found !== undefined) return found
  return {
    value: 's7_1200',
    label: '西门子 S7-1200',
    connectionMode: 'rack_slot',
    rack: '0',
    slot: '1',
    localTsap: '0100',
    remoteTsap: '0200',
    connectionType: 'op',
    maxPduBytes: '240',
    hint: '',
  }
}

/** 简要描述 S7 数据源的型号与握手参数，供详情头展示。@param options 数据源 options_json */
export function formatS7Summary(
  options: Readonly<Record<string, string>>,
): string {
  const model = options['plc_model'] ?? 's7_1200'
  const label = model.toUpperCase().replaceAll('_', '-')
  const mode = options['connection_mode'] ?? 'rack_slot'
  if (mode === 'tsap') {
    const local = (options['local_tsap'] ?? '0100').toUpperCase()
    const remote = (options['remote_tsap'] ?? '0200').toUpperCase()
    return `${label} · TSAP ${local}/${remote}`
  }
  const rack = options['rack'] ?? '0'
  const slot = options['slot'] ?? '1'
  return `${label} · Rack ${rack} / Slot ${slot}`
}

/** 判断主机串是否为明确 IP（与后端 ipaddress 同口径）。@param host 主机部分 */
function isExplicitIp(host: string): boolean {
  if (IPV4_PATTERN.test(host)) return true
  const bare =
    host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host
  return bare.includes(':') && /^[0-9a-fA-F:]+$/.test(bare)
}

/** 校验 s7://IP:端口 端点。@param value 端点字符串 */
export function validateS7Endpoint(value: string): string | null {
  try {
    const parsed = new URL(value.trim())
    if (
      parsed.protocol !== 's7:' ||
      !parsed.hostname ||
      parsed.username ||
      parsed.password ||
      (parsed.pathname !== '' && parsed.pathname !== '/') ||
      parsed.search ||
      parsed.hash
    )
      return '请填写 s7://IP:端口 格式的地址（如 s7://192.168.10.20:102）'
    if (!parsed.port) return 'S7 Endpoint 必须明确指定端口（默认 102）'
    const port = Number(parsed.port)
    if (!Number.isInteger(port) || port < 1 || port > 65535)
      return 'S7 端口须在 1–65535 之间'
    if (!isExplicitIp(parsed.hostname))
      return 'S7 目标必须填写明确的 IP 地址，不能使用域名'
    return null
  } catch {
    return 'Endpoint 地址格式不正确，请使用 s7://IP:端口'
  }
}

function validateOneOption(key: string, rawValue: string): string | null {
  if (!KNOWN_KEYS.has(key)) return `不支持的 S7 连接参数 ${key}`
  const value = rawValue.trim()
  const range = INTEGER_OPTIONS[key]
  if (range !== undefined) {
    const [min, max] = range
    const num = Number(value)
    return !/^\d+$/.test(value) || num < min || num > max
      ? `连接参数 ${key} 须是 ${min}–${max} 的整数`
      : null
  }
  if (key === 'plc_model')
    return S7_PLC_MODELS.some((one) => one === value)
      ? null
      : `不支持的 PLC 型号：${value}`
  if (key === 'connection_mode')
    return S7_CONNECTION_MODES.some((one) => one === value)
      ? null
      : '连接模式只能是 rack_slot 或 tsap'
  if (key === 'connection_type')
    return S7_CONNECTION_TYPES.some((one) => one === value)
      ? null
      : '连接类型只能是 op、pg 或 s7_basic'
  return TSAP_PATTERN.test(value)
    ? null
    : `${key} 必须是 4 位十六进制数（如 0100）`
}

/** 校验全部 S7 连接参数。@param options 连接参数 */
export function validateS7Options(
  options: Readonly<Record<string, string>>,
): string | null {
  for (const [key, rawValue] of Object.entries(options)) {
    const problem = validateOneOption(key, rawValue)
    if (problem !== null) return problem
  }
  return null
}
