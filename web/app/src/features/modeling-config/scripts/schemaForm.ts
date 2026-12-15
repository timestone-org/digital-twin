/**
 * @fileoverview 把算子的 JSON Schema 摊成一张扁平的字段表，参数面板照着它渲染。
 *
 * ⚠ 枚举必须**解引用**：Pydantic 把枚举提到 `$defs` 里、字段上只留一个 `$ref`，
 * 不跟着跳一层的话所有枚举字段都会退化成一个自由文本框，用户能填进去任何词，
 * 而错误要等到运行那一刻才由后端报出来。
 */

/**
 * 一个字段该用哪种控件。`table`/`column`/`moment` 来自 `x-dt-widget`。
 *
 * ⚠ `column` 与 `columns` 是两种控件而不是一种：`x-dt-widget:"column"` 同时挂在
 * 单值字段（切分的「目标列」是一个 `string`）与多值字段（「处理哪些列」是一个
 * 数组）上，一律当多选渲染的话，单值字段会被存成数组——typecheck 与 lint 都不
 * 拦，要到后端才报「要填一段文字」。
 */
export type FieldWidget =
  | 'text'
  | 'number'
  | 'integer'
  | 'switch'
  | 'select'
  | 'column'
  | 'columns'
  | 'table'
  | 'moment'
  | 'column-aggregations'
  | 'json'
  | 'multi-select'
  | 'integer-list'
  | 'number-list'
  | 'text-list'
  | 'bdm-identifiers'

/** 参数面板里的一行。 */
export interface FormField {
  key: string
  label: string
  hint: string
  help?: string | undefined
  widget: FieldWidget
  isRequired: boolean
  options: readonly { value: string; label: string }[]
  min: number | null
  max: number | null
  fallback: unknown
  minItems?: number | null
  maxItems?: number | null
  minLength?: number | null
  maxLength?: number | null
  isMinExclusive?: boolean
  isMaxExclusive?: boolean
  jsonType?: 'object' | 'array' | undefined
  step?: number | null
  multipleOf?: number | null
  itemMin?: number | null
  itemMax?: number | null
  hasUniqueItems?: boolean
  visibleWhen?: Readonly<Record<string, readonly unknown[]>> | undefined
  isOrdered?: boolean | undefined
  isNullable?: boolean | undefined
}

interface RawSchema {
  properties?: Record<string, unknown>
  required?: unknown
  $defs?: Record<string, unknown>
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function asText(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function asNumber(value: unknown): number | null {
  return typeof value === 'number' ? value : null
}

function choiceOf(part: string): [string, string] | null {
  const separator = part.indexOf('=')
  return separator > 0
    ? [part.slice(0, separator).trim(), part.slice(separator + 1).trim()]
    : null
}

/** 跟着 `$ref` 跳进 `$defs`，把两层合成一层。 */
function deref(
  field: Record<string, unknown>,
  defs: Record<string, unknown>,
): Record<string, unknown> {
  const ref = asText(field['$ref'])
  const name = ref.startsWith('#/$defs/') ? ref.slice('#/$defs/'.length) : ''
  const resolved = name === '' ? field : { ...asRecord(defs[name]), ...field }
  const variants = resolved['anyOf']
  if (!Array.isArray(variants)) return resolved
  const concrete = variants
    .map(asRecord)
    .filter((item) => item['type'] !== 'null')
  return concrete.length === 1
    ? { ...asRecord(concrete[0]), ...resolved }
    : resolved
}

/**
 * 从描述里认出 `值=说明` 这样的成对写法，给枚举当选项文案。
 *
 * ⚠ 必须**每个枚举值都对得上**才用，否则宁可显示原始值：只覆盖一半时用户会以为
 * 剩下那几个选项坏了。
 */
function labelsFrom(
  hint: string,
  values: readonly string[],
): Map<string, string> {
  const pairs = new Map<string, string>()
  for (const part of hint.split(/[；;]/)) {
    const choice = choiceOf(part)
    if (choice !== null) pairs.set(...choice)
  }
  if (!values.every((value) => pairs.has(value)))
    return new Map<string, string>()
  return pairs
}

function optionsOf(field: Record<string, unknown>): FormField['options'] {
  const raw = field['enum']
  if (!Array.isArray(raw)) return []
  const values = raw.filter((item): item is string => typeof item === 'string')
  const labels = labelsFrom(asText(field['description']), values)
  return values.map((value) => ({ value, label: labels.get(value) ?? value }))
}

/** 保留字段说明中仍需单独展示的部分。 */
function hintOf(
  key: string,
  description: string,
  options: FormField['options'],
): string {
  if (options.length === 0) return description
  if (key === 'algorithm') {
    return '选择算法，下方只显示适用参数；切换算法会保留其他参数配置。'
  }
  const labels = new Map(options.map(({ value, label }) => [value, label]))
  const parts = description.split(/[；;]/)
  const remaining = parts.filter((part) => {
    const choice = choiceOf(part)
    return choice === null || labels.get(choice[0]) !== choice[1]
  })
  return remaining.length === parts.length
    ? description
    : remaining
        .map((part) => part.trim())
        .filter(Boolean)
        .join('；')
}

const DIRECT_WIDGETS: Readonly<Record<string, FieldWidget | undefined>> = {
  'bdm-identifiers': 'bdm-identifiers',
  table: 'table',
  moment: 'moment',
  'column-aggregations': 'column-aggregations',
  'energy-rules-json': 'json',
}

function widgetOf(
  field: Record<string, unknown>,
  options: FormField['options'],
  item: Record<string, unknown>,
): FieldWidget {
  const marked = asText(field['x-dt-widget'])
  const type = asText(field['type'])
  const custom = DIRECT_WIDGETS[marked]
  if (custom !== undefined) return custom
  if (marked === 'column') return type === 'array' ? 'columns' : 'column'
  if (type === 'array') return arrayWidget(item, options)
  if (options.length > 0) return 'select'
  if (type === 'boolean') return 'switch'
  if (type === 'integer') return 'integer'
  if (type === 'number') return 'number'
  return 'text'
}

function arrayWidget(
  item: Record<string, unknown>,
  options: FormField['options'],
): FieldWidget {
  if (options.length > 0) return 'multi-select'
  if (item['type'] === 'integer') return 'integer-list'
  return item['type'] === 'number' ? 'number-list' : 'text-list'
}

/** 跨算子含义一致的参数，按配置键补充释义。 */
const PARAMETER_HELP = new Map([
  [
    'target_column',
    '模型要预测的实际观测值所在列。训练时用于拟合模型，评估时用于核对预测结果。',
  ],
  ['test_ratio', '预留给模型评估的样本比例。例如 0.2 表示预留约 20% 的样本。'],
  [
    'random_state',
    '控制随机抽样、切分或训练使用的随机序列。复现实验时请保持种子和输入数据一致。',
  ],
  [
    'folds',
    '交叉验证将数据划分为多个子集，分轮训练和评估。每一轮使用的训练数据由切分方式决定。',
  ],
  [
    'n_components',
    '将多个相关特征组合为少量新特征。保留的主成分越多，通常能保留越多原始信息。',
  ],
  [
    'window',
    '每次统计包含当前行及其前面的若干行。例如宽度为 3 时，使用当前行和前两行。',
  ],
  [
    'tolerance_ms',
    '左右两条记录允许的最大时间差。设为 0 时，只有时间戳完全相同的记录才能匹配。',
  ],
  [
    'max_null_ratio',
    '空值数占该列总行数的比例。例如上限为 0.2 时，仅删除空值率超过 20% 的列。',
  ],
  [
    'positive_label',
    '指定需要重点识别的类别。例如 1 表示异常时，将 1 设为正类，召回率即为实际异常中被正确识别的比例。',
  ],
  [
    'positive_threshold',
    '预测概率达到该值时判为正类。降低阈值通常能减少漏判，也可能增加误判。',
  ],
  [
    'quantile',
    '根据正常样本的异常分数分布确定阈值。例如 0.95 对应第 95 百分位数。',
  ],
  [
    'regularization',
    '限制模型系数的大小，减少模型对训练样本中偶然波动的依赖。',
  ],
  [
    'regularization_strength',
    '此处使用正则化强度的倒数 C。C 越小，对模型系数的约束越强。',
  ],
  ['alpha', '控制对模型系数的约束程度。数值越大，系数通常越接近零。'],
  [
    'l1_ratio',
    '控制两种正则化方式的相对权重。越接近 1，越倾向于将部分特征的系数压缩为零。',
  ],
  [
    'min_samples_leaf',
    '每个叶节点至少包含的训练样本数。增大该值可减少仅针对少数样本的分裂。',
  ],
  ['n_clusters', '期望将样本划分成的组数。同一组中的样本通常具有相似特征。'],
  [
    'reg_covar',
    '在协方差矩阵的对角线上增加一个小量，降低特征高度相关时出现数值不稳定的风险。',
  ],
])

function isNullableSchema(
  field: Record<string, unknown>,
  defs: Record<string, unknown>,
): boolean {
  const ref = asText(field['$ref'])
  const name = ref.startsWith('#/$defs/') ? ref.slice('#/$defs/'.length) : ''
  const resolved = name === '' ? field : { ...asRecord(defs[name]), ...field }
  const variants = resolved['anyOf']
  return (
    Array.isArray(variants) &&
    variants.some((item) => asRecord(item)['type'] === 'null')
  )
}

function fieldOf(
  key: string,
  value: unknown,
  defs: Record<string, unknown>,
  required: ReadonlySet<string>,
): FormField {
  const raw = asRecord(value)
  const field = deref(raw, defs)
  const item = deref(asRecord(field['items']), defs)
  const choices = field['type'] === 'array' ? item : field
  const options = optionsOf(
    field['x-dt-widget'] === 'column-aggregations'
      ? {
          ...deref(asRecord(field['additionalProperties']), defs),
          description: field['description'],
        }
      : { ...choices, description: field['description'] },
  )
  const jsonType = structureType(field)
  return {
    key,
    label: asText(field['title']) || key,
    help: PARAMETER_HELP.get(key),
    hint: hintOf(key, asText(field['description']), options),
    widget: widgetOf(field, options, item),
    isRequired: required.has(key),
    isNullable: isNullableSchema(raw, defs),
    options,
    ...constraintsOf(field, item),
    jsonType,
    visibleWhen: visibilityOf(field),
    isOrdered: field['x-dt-ordered'] === true,
    fallback:
      field['default'] ??
      (field['x-dt-widget'] === 'energy-rules-json'
        ? jsonType === 'array'
          ? []
          : {}
        : field['default']),
  }
}

function visibilityOf(
  field: Record<string, unknown>,
): FormField['visibleWhen'] {
  const conditions = Object.entries(asRecord(field['x-dt-visible-when']))
  if (conditions.length === 0) return undefined
  return Object.fromEntries(
    conditions.map(([key, values]) => [
      key,
      Array.isArray(values) ? values : [],
    ]),
  )
}

export function visibleFields(
  fields: readonly FormField[],
  config: Record<string, unknown>,
): readonly FormField[] {
  return fields.filter((field) =>
    Object.entries(field.visibleWhen ?? {}).every(([key, values]) => {
      const current =
        config[key] === undefined
          ? fields.find((item) => item.key === key)?.fallback
          : config[key]
      return values.includes(current)
    }),
  )
}

function structureType(field: Record<string, unknown>): FormField['jsonType'] {
  if (field['type'] === 'array') return 'array'
  return field['type'] === 'object' ? 'object' : undefined
}

function constraintsOf(
  field: Record<string, unknown>,
  item: Record<string, unknown>,
) {
  return {
    min: asNumber(field['minimum'] ?? field['exclusiveMinimum']),
    max: asNumber(field['maximum'] ?? field['exclusiveMaximum']),
    isMinExclusive: typeof field['exclusiveMinimum'] === 'number',
    isMaxExclusive: typeof field['exclusiveMaximum'] === 'number',
    minItems: asNumber(field['minItems']),
    maxItems: asNumber(field['maxItems']),
    minLength: asNumber(field['minLength']),
    maxLength: asNumber(field['maxLength']),
    step: asNumber(field['x-dt-step']),
    multipleOf: asNumber(field['multipleOf']),
    itemMin: asNumber(item['minimum']),
    itemMax: asNumber(item['maximum']),
    hasUniqueItems: field['uniqueItems'] === true,
  }
}

/** 把一份算子 schema 摊成字段表。认不出来的键一律跳过。 */
export function fieldsOf(schema: Record<string, unknown>): FormField[] {
  const raw = schema as RawSchema
  const defs = asRecord(raw.$defs)
  const required = new Set(
    (Array.isArray(raw.required) ? raw.required : []).filter(
      (item): item is string => typeof item === 'string',
    ),
  )
  return Object.entries(asRecord(raw.properties)).map(([key, value]) =>
    fieldOf(key, value, defs, required),
  )
}

/** 一份参数的初值：schema 里写了默认就用它，没写按控件给空值。 */
export function defaultsOf(
  fields: readonly FormField[],
): Record<string, unknown> {
  const config: Record<string, unknown> = {}
  for (const field of fields) {
    if (field.fallback !== undefined) {
      config[field.key] = field.fallback
      continue
    }
    if (field.widget === 'column-aggregations') config[field.key] = {}
    else if (
      ['columns', 'bdm-identifiers', 'multi-select'].includes(field.widget) ||
      field.widget.endsWith('-list')
    )
      config[field.key] = []
    else if (field.widget === 'switch') config[field.key] = false
    else if (field.widget === 'number' || field.widget === 'integer') {
      config[field.key] = null
    } else config[field.key] = ''
  }
  return config
}

/**
 * 台账清单现在处于哪一步。`denied` 退回手填、`failed` 给重试——两者的处置
 * 完全不同，不能合成一句提示。
 */
export type TableListState = 'loading' | 'ready' | 'empty' | 'denied' | 'failed'

/** 参数面板要的两份下拉数据，以及拿不到时的那句人话。 */
export interface FormOptions {
  tables: readonly { code: string; name: string }[]
  tablesState: TableListState
  /** 台账下拉列不出东西时的原因。 */
  tablesNote: string
  columns: readonly { key: string; name: string }[]
  /** 列选择器列不出东西时的原因。 */
  columnsNote: string
}

/** 这个字段现在的值是不是就是 schema 给的默认值。 */
export function isDefault(field: FormField, value: unknown): boolean {
  if (value === undefined) return true
  if (field.fallback === undefined) return value === undefined
  return JSON.stringify(value) === JSON.stringify(field.fallback)
}

/**
 * 必填却空着时的那句话；不该报的时候给空串。
 *
 * ⚠ 只挡**必填且没有默认值**的：有默认值的字段留空是合法的，运行时按默认走。
 */
export function missingHint(field: FormField, value: unknown): string {
  if (!field.isRequired || field.fallback !== undefined) return ''
  const isBlank =
    value === undefined ||
    value === null ||
    value === '' ||
    (Array.isArray(value) && value.length === 0)
  return isBlank ? '此项为必填项' : ''
}
