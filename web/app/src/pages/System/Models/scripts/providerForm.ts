/** @fileoverview 供应商表单状态构造、字段校验及请求入参转换。 */
import type {
  KnowledgeReasoningEffort,
  LlmModelKind,
  LlmProvider,
  LlmProviderKind,
} from '@dt/contracts'
import { LLM_MODEL_KINDS } from '@dt/contracts'

import type {
  LlmModelInput,
  LlmProviderCreateInput,
  LlmProviderUpdateInput,
} from '@/api/llmProviders'

/** 表单中的单行模型配置。 */
export interface ModelRow {
  knowledgeEffort?: KnowledgeReasoningEffort | null | undefined
  /** 列表渲染用的稳定键。 */
  key: string
  name: string
  kind: LlmModelKind
  hasVision: boolean
  dimensions: string
}

/** 供应商编辑表单的数据结构。 */
export interface ProviderForm {
  name: string
  /** 接入形态标识。 */
  kind: string
  baseUrl: string
  /** API 密钥，编辑态留空表示保留原密钥。 */
  apiKey: string
  isEnabled: boolean
  /** 额外请求体 JSON 原文。 */
  extraBody: string
  /** 默认推理档位。 */
  defaultEffort: string
  /** 重排请求格式。 */
  rerankDialect: string
  mrlSourceDimensions: string
  lang: string
  formulaEnabled: boolean
  tableEnabled: boolean
  notes: string
  models: ModelRow[]
}

const OPTION_DEFAULT_EFFORT = 'default_effort' // 形态配置中的默认推理档位键
const OPTION_RERANK_DIALECT = 'rerank_dialect' // 形态配置中的重排格式键
const OPTION_MRL_SOURCE_DIMENSIONS = 'mrl_source_dimensions' // 形态配置中的嵌入原始维数键

export const DEFAULT_KIND = 'openai_compat' // 默认供应商接入形态

/**
 * 按形态码查找对应的供应商形态。
 * @param kinds 供应商形态列表
 * @param code 形态码
 */
export function kindOf(
  kinds: readonly LlmProviderKind[],
  code: string,
): LlmProviderKind | null {
  return kinds.find((one) => one.code === code) ?? null
}

export const MAX_MODELS = 64 // 单个供应商允许登记的模型数量上限

// 固定模型行形态的默认模型生成器
const FIXED_MODEL_ROWS = new Map<string, () => ModelRow>([
  ['mineru', () => ({ ...emptyRow('parser'), name: 'pipeline' })],
  ['funasr', () => ({ ...emptyRow('asr'), name: '2pass' })],
])

/**
 * 创建指定形态的空供应商表单。
 * @param kind 供应商接入形态码
 */
export function emptyForm(kind: string = DEFAULT_KIND): ProviderForm {
  const fixedModel = FIXED_MODEL_ROWS.get(kind)
  return {
    name: '',
    kind,
    baseUrl: '',
    apiKey: '',
    isEnabled: true,
    extraBody: '',
    defaultEffort: '',
    rerankDialect: '',
    mrlSourceDimensions: '',
    lang: 'ch',
    formulaEnabled: true,
    tableEnabled: true,
    notes: '',
    models: fixedModel === undefined ? [] : [fixedModel()],
  }
}

let rowSeq = 0

/** 生成唯一的模型行键。 */
function nextRowKey(): string {
  rowSeq += 1
  return `row-${rowSeq}`
}

/**
 * 创建指定种类的空模型行。
 * @param kind 模型种类
 */
export function emptyRow(kind: LlmModelKind = 'chat'): ModelRow {
  return { key: nextRowKey(), name: '', kind, hasVision: false, dimensions: '' }
}

/**
 * 将已有供应商数据转换为表单默认值。
 * @param provider 待编辑的供应商
 */
export function formOf(provider: LlmProvider): ProviderForm {
  const native = provider.options?.[OPTION_MRL_SOURCE_DIMENSIONS]
  return {
    name: provider.name,
    kind: provider.kind,
    baseUrl: provider.base_url,
    apiKey: '',
    isEnabled: provider.is_enabled,
    extraBody:
      provider.extra_body === null
        ? ''
        : JSON.stringify(provider.extra_body, null, 2),
    defaultEffort: optionText(provider.options, OPTION_DEFAULT_EFFORT),
    rerankDialect: optionText(provider.options, OPTION_RERANK_DIALECT),
    mrlSourceDimensions: typeof native === 'number' ? String(native) : '',
    lang: optionText(provider.options, 'lang') || 'ch',
    formulaEnabled: provider.options?.formula_enabled !== false,
    tableEnabled: provider.options?.table_enabled !== false,
    notes: provider.notes,
    models: provider.models.map((one) => ({
      key: nextRowKey(),
      name: one.name,
      kind: isModelKind(one.kind) ? one.kind : 'chat',
      hasVision: one.has_vision,
      knowledgeEffort: one.knowledge_reasoning_effort ?? undefined,
      dimensions: one.dimensions === null ? '' : String(one.dimensions),
    })),
  }
}

/**
 * 根据模型代号推断模型种类。
 * @param name 模型代号
 */
function guessKind(name: string): LlmModelKind {
  if (/rerank/i.test(name)) return 'rerank'
  return /embed/i.test(name) ? 'embedding' : 'chat'
}

/**
 * 根据模型代号生成建议的模型表单行。
 * @param name 模型代号
 */
export function suggestedRow(name: string): ModelRow {
  const kind = guessKind(name)
  return {
    key: nextRowKey(),
    name,
    kind,
    hasVision: kind === 'chat' && /vision|vl|omni|4o/i.test(name),
    dimensions: '',
  }
}

/**
 * 读取形态配置中的字符串字段，缺失或非字符串时返回空串。
 * @param options 形态配置对象
 * @param key 配置键名
 */
export function optionText(
  options: Record<string, unknown> | null,
  key: string,
): string {
  const found = options?.[key]
  return typeof found === 'string' ? found : ''
}

/**
 * 判断字符串是否为有效的模型种类。
 * @param value 待判断的值
 */
export function isModelKind(value: string): value is LlmModelKind {
  return (LLM_MODEL_KINDS as readonly string[]).includes(value)
}

/**
 * 解析额外请求体 JSON 文本，空串返回 null，格式非法时抛出错误。
 * @param text 额外请求体文本
 */
export function parseExtraBody(text: string): Record<string, unknown> | null {
  const trimmed = text.trim()
  if (trimmed === '') return null
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    throw new Error('额外请求体的 JSON 格式无效')
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('额外请求体必须为 JSON 对象')
  }
  return { ...parsed }
}

/**
 * 校验供应商表单并返回第一条错误提示，通过时返回 null。
 * @param form 表单数据
 * @param kind 供应商形态信息
 * @param isEdit 是否为编辑模式
 */
export function validateForm(
  form: ProviderForm,
  kind: LlmProviderKind | null,
  isEdit: boolean,
): string | null {
  return (
    validateEndpoint(form, kind, isEdit) ??
    validateModels(form.models, kind) ??
    validateMrlDimensions(form) ??
    validateExtraBody(form.extraBody)
  )
}

/**
 * 判断表单是否支持配置嵌入原始维数。
 * @param form 表单数据
 */
function supportsMrlDimensions(form: ProviderForm): boolean {
  return (
    form.kind === DEFAULT_KIND &&
    form.models.some((row) => row.kind === 'embedding')
  )
}

/**
 * 校验嵌入原始维数配置。
 * @param form 表单数据
 */
function validateMrlDimensions(form: ProviderForm): string | null {
  if (!supportsMrlDimensions(form) || form.mrlSourceDimensions.trim() === '') {
    return null
  }
  const source = Number(form.mrlSourceDimensions)
  if (!Number.isInteger(source) || source <= 0 || source > 65536) {
    return '请填写有效的嵌入原始维数'
  }
  if (
    form.models.some(
      (row) => row.kind === 'embedding' && Number(row.dimensions) >= source,
    )
  ) {
    return '嵌入原始维数须大于登记的目标维数'
  }
  return null
}

/**
 * 校验供应商名称、端点地址与密钥字段。
 * @param form 表单数据
 * @param kind 供应商形态信息
 * @param isEdit 是否为编辑模式
 */
function validateEndpoint(
  form: ProviderForm,
  kind: LlmProviderKind | null,
  isEdit: boolean,
): string | null {
  if (form.kind === 'mineru' && !form.lang.trim()) return '请填写 OCR 语言'
  if (form.name.trim() === '') return '请填写供应商名称'
  if (kind !== null && !kind.is_endpoint_required) return null
  if (form.kind === 'funasr') return validateFunAsrUrl(form.baseUrl)
  if (!/^https?:\/\/[^\s/]+/.test(form.baseUrl.trim())) {
    return '端点地址须以 http:// 或 https:// 开头，并包含主机名。'
  }
  if (!isEdit && form.apiKey.trim() === '') return '请填写 API 密钥'
  return null
}

/**
 * 校验 FunASR WebSocket 端点地址。
 * @param input 端点地址文本
 */
export function validateFunAsrUrl(input: string): string | null {
  const value = input.trim()
  const message = '请输入完整的 ws:// 或 wss:// 地址，省略凭据、查询参数和片段'
  if (!/^wss?:\/\/[^/\s@]+(?:\/|$)/.test(value) || /[\s\\?#]/.test(value)) {
    return message
  }
  try {
    const url = new URL(value)
    return !url.hostname || url.username || url.password || url.port === '0'
      ? message
      : null
  } catch {
    return message
  }
}

/**
 * 校验模型列表数量、类型与重复性。
 * @param rows 模型行列表
 * @param kind 供应商形态信息
 */
function validateModels(
  rows: ModelRow[],
  kind: LlmProviderKind | null,
): string | null {
  if (rows.length > MAX_MODELS) return `最多登记 ${MAX_MODELS} 个模型`
  const names = new Set<string>()
  for (const [index, row] of rows.entries()) {
    const label = `第 ${index + 1} 行模型`
    if (kind !== null && !kind.model_kinds.includes(row.kind)) {
      return `${label}类型不受供应商「${kind.label}」支持`
    }
    const rejected = validateRow(row, label, names)
    if (rejected !== null) return rejected
    names.add(row.name.trim())
  }
  return null
}

/**
 * 校验单行模型配置。
 * @param row 模型行数据
 * @param label 行错误提示前缀
 * @param seen 已出现的模型代号集合
 */
function validateRow(
  row: ModelRow,
  label: string,
  seen: ReadonlySet<string>,
): string | null {
  if (row.name.trim() === '') return `${label}缺少模型代号`
  if (seen.has(row.name.trim())) return `${label}的代号与已有模型重复`
  if (row.kind !== 'embedding') return null
  const dims = Number(row.dimensions)
  if (!Number.isInteger(dims) || dims <= 0) {
    return `${label}的嵌入向量维数必须为正整数`
  }
  return null
}

/**
 * 校验额外请求体文本格式。
 * @param text 额外请求体文本
 */
function validateExtraBody(text: string): string | null {
  try {
    parseExtraBody(text)
  } catch (caught) {
    return caught instanceof Error ? caught.message : '额外请求体不合法'
  }
  return null
}

/**
 * 将表单模型行转换为接口模型入参列表。
 * @param rows 模型行列表
 */
function modelInputs(rows: ModelRow[]): LlmModelInput[] {
  return rows.map((row) => ({
    name: row.name.trim(),
    ...(row.kind === 'chat' && row.knowledgeEffort !== undefined
      ? { knowledge_reasoning_effort: row.knowledgeEffort }
      : {}),
    kind: row.kind,
    has_vision: row.kind === 'chat' && row.hasVision,
    dimensions: row.kind === 'embedding' ? Number(row.dimensions) : null,
  }))
}

/**
 * 提取当前供应商形态对应的配置对象，无有效配置时返回 null。
 * @param form 表单数据
 * @param kind 供应商形态信息
 */
function optionsOf(
  form: ProviderForm,
  kind: LlmProviderKind | null,
): Record<string, unknown> | null {
  if (kind === null) return null
  if (kind.code === 'mineru') {
    return {
      lang: form.lang.trim(),
      formula_enabled: form.formulaEnabled,
      table_enabled: form.tableEnabled,
    }
  }
  const made: Record<string, unknown> = {}
  if (
    kind.code === DEFAULT_KIND &&
    supportsMrlDimensions(form) &&
    form.mrlSourceDimensions.trim() !== ''
  ) {
    made[OPTION_MRL_SOURCE_DIMENSIONS] = Number(form.mrlSourceDimensions)
  }
  if (kind.efforts.length > 0 && form.defaultEffort !== '') {
    made[OPTION_DEFAULT_EFFORT] = form.defaultEffort
  }
  if (kind.rerank_dialects.length > 0 && form.rerankDialect !== '') {
    made[OPTION_RERANK_DIALECT] = form.rerankDialect
  }
  return Object.keys(made).length === 0 ? null : made
}

/**
 * 将表单数据转换为创建供应商请求入参。
 * @param form 表单数据
 * @param kind 供应商形态信息
 */
export function toCreateInput(
  form: ProviderForm,
  kind: LlmProviderKind | null,
): LlmProviderCreateInput {
  const input: LlmProviderCreateInput = {
    name: form.name.trim(),
    kind: form.kind,
    is_enabled: form.isEnabled,
    options: optionsOf(form, kind),
    models: modelInputs(form.models),
    notes: form.notes.trim(),
  }
  if (kind !== null && !kind.is_endpoint_required) return input
  input.base_url = form.baseUrl.trim()
  if (form.kind !== 'funasr' || form.apiKey.trim() !== '') {
    input.api_key = form.apiKey.trim()
  }
  input.extra_body = parseExtraBody(form.extraBody)
  return input
}

/**
 * 将表单数据转换为更新供应商请求入参。
 * @param form 表单数据
 * @param kind 供应商形态信息
 */
export function toUpdateInput(
  form: ProviderForm,
  kind: LlmProviderKind | null,
): LlmProviderUpdateInput {
  const input: LlmProviderUpdateInput = {
    name: form.name.trim(),
    is_enabled: form.isEnabled,
    options: optionsOf(form, kind),
    models: modelInputs(form.models),
    notes: form.notes.trim(),
  }
  if (kind !== null && !kind.is_endpoint_required) return input
  input.base_url = form.baseUrl.trim()
  input.extra_body = parseExtraBody(form.extraBody)
  if (form.apiKey.trim() !== '') input.api_key = form.apiKey.trim()
  return input
}
