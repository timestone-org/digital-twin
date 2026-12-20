/** @fileoverview 建模命令和切换历史与 platform OpenAPI 的字段、可空性及路径契约。 */
import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, expectTypeOf, it } from 'vitest'
import type { updateModelDeployment } from '@/api/modeling'

import {
  MODELING_COMMAND_OPERATIONS,
  MODELING_COMMAND_STATES,
} from '@dt/contracts'
import type {
  ModelDeploymentSwitch,
  ModelingCommand,
  ModelingCommandFailure,
  ModelingCommandOperation,
  ModelingCommandState,
  ModelingDeletionDeployment,
  ModelingDeletionImpact,
  ModelingDeletionInput,
} from '@dt/contracts'

/** 线形字段对应的基础数据类型映射。 */
type WireKind<T> =
  NonNullable<T> extends string
    ? 'string'
    : NonNullable<T> extends number
      ? 'integer'
      : NonNullable<T> extends boolean
        ? 'boolean'
        : NonNullable<T> extends readonly unknown[]
          ? 'array'
          : 'object'

/** 对象各字段对应的线形契约约束映射。 */
type Fields<T> = {
  [Key in keyof T]-?: {
    type: WireKind<T[Key]>
    isNullable: null extends T[Key] ? true : false
    isRequired: Record<string, never> extends Pick<T, Key> ? false : true
    reference?: string
    format?: 'uuid' | 'date-time'
    itemsReference?: string
    valuesReference?: string
  }
}

/** 单个 OpenAPI 字段的契约描述。 */
interface WireField {
  type: string
  isNullable: boolean
  isRequired: boolean
  reference?: string
  format?: string
  itemsReference?: string
  valuesReference?: string
}

// 命令失败载荷字段契约
const FAILURE = {
  code: { type: 'integer', isNullable: false, isRequired: true },
  message: { type: 'string', isNullable: false, isRequired: true },
  details: {
    type: 'array',
    isNullable: false,
    isRequired: true,
    itemsReference: 'FieldErrorOut',
  },
} satisfies Fields<ModelingCommandFailure>

// 部署切换记录字段契约
const SWITCH = {
  id: { type: 'string', isNullable: false, isRequired: true, format: 'uuid' },
  deployment_id: {
    type: 'string',
    isNullable: true,
    isRequired: true,
    format: 'uuid',
  },
  deployment_code: { type: 'string', isNullable: false, isRequired: true },
  from_model_version_id: {
    type: 'string',
    isNullable: false,
    isRequired: true,
    format: 'uuid',
  },
  to_model_version_id: {
    type: 'string',
    isNullable: false,
    isRequired: true,
    format: 'uuid',
  },
  revision: { type: 'integer', isNullable: false, isRequired: true },
  rollback_of_id: {
    type: 'string',
    isNullable: true,
    isRequired: true,
    format: 'uuid',
  },
  is_signature_change_confirmed: {
    type: 'boolean',
    isNullable: false,
    isRequired: true,
  },
  created_by_name: { type: 'string', isNullable: false, isRequired: true },
  created_at: {
    type: 'string',
    isNullable: false,
    isRequired: true,
    format: 'date-time',
  },
} satisfies Fields<ModelDeploymentSwitch>

// 建模命令状态字段契约
const COMMAND = {
  id: { type: 'string', isNullable: false, isRequired: true, format: 'uuid' },
  operation: { type: 'string', isNullable: false, isRequired: true },
  resource_id: {
    type: 'string',
    isNullable: true,
    isRequired: true,
    format: 'uuid',
  },
  state: { type: 'string', isNullable: false, isRequired: true },
  http_status: { type: 'integer', isNullable: true, isRequired: true },
  result: {
    type: 'object',
    isNullable: true,
    isRequired: true,
    valuesReference: 'JsonValue',
  },
  error: {
    type: 'object',
    isNullable: true,
    isRequired: true,
    reference: 'CommandFailureOut',
  },
  created_at: {
    type: 'string',
    isNullable: false,
    isRequired: true,
    format: 'date-time',
  },
  completed_at: {
    type: 'string',
    isNullable: true,
    isRequired: true,
    format: 'date-time',
  },
  trace_id: { type: 'string', isNullable: false, isRequired: true },
  is_verification_required: {
    type: 'boolean',
    isNullable: false,
    isRequired: true,
  },
} satisfies Fields<ModelingCommand>

// 必填非空字符串字段契约
const REQUIRED_STRING = {
  type: 'string',
  isNullable: false,
  isRequired: true,
} as const
const REQUIRED_INTEGER = { ...REQUIRED_STRING, type: 'integer' } as const // 必填非空整数字段契约
const REQUIRED_BOOLEAN = { ...REQUIRED_STRING, type: 'boolean' } as const // 必填非空布尔字段契约
const REQUIRED_ARRAY = { ...REQUIRED_STRING, type: 'array' } as const // 必填非空数组字段契约

// 删除影响中的部署摘要字段契约
const DELETION_DEPLOYMENT = {
  id: { ...REQUIRED_STRING, format: 'uuid' },
  name: REQUIRED_STRING,
  code: REQUIRED_STRING,
  is_enabled: REQUIRED_BOOLEAN,
} satisfies Fields<ModelingDeletionDeployment>

// 删除影响评估出参字段契约
const DELETION_IMPACT = {
  run_count: REQUIRED_INTEGER,
  version_count: REQUIRED_INTEGER,
  switch_count: REQUIRED_INTEGER,
  has_schedule: REQUIRED_BOOLEAN,
  deployments: {
    ...REQUIRED_ARRAY,
    itemsReference: 'ModelingDeletionDeploymentOut',
  },
  formula_codes: REQUIRED_ARRAY,
  blocked_reason: { ...REQUIRED_STRING, isNullable: true },
  confirmation_token: REQUIRED_STRING,
} satisfies Fields<ModelingDeletionImpact>

// 删除确认入参字段契约
const DELETION_INPUT = {
  confirmation_token: REQUIRED_STRING,
} satisfies Fields<ModelingDeletionInput>

// platform-server OpenAPI 规范文件路径
const SPEC_PATH = join(
  process.cwd(),
  '..',
  'server',
  'services',
  'platform-server',
  'openapi.json',
)
const SPEC: unknown = JSON.parse(readFileSync(SPEC_PATH, 'utf8')) // 已解析的 OpenAPI 规范对象

/**
 * 判断值是否为非数组对象。
 * @param value 待检查的值
 */
function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * 将值断言为非数组对象并返回。
 * @param value 待转换的规范节点
 */
function objectOf(value: unknown): Record<string, unknown> {
  if (!isObject(value)) {
    throw new Error('OpenAPI 字段不是对象')
  }
  return value
}

/**
 * 按键路径逐层读取对象属性。
 * @param value 根对象
 * @param keys 属性路径键列表
 */
function readAt(value: unknown, keys: readonly string[]): unknown {
  return keys.reduce<unknown>((current, key) => objectOf(current)[key], value)
}

/**
 * 校验单个字段的可空性、类型、格式与引用是否符合契约。
 * @param schema 字段对应的规范定义
 * @param expected 预期的字段契约
 */
function checkField(schema: unknown, expected: WireField): void {
  const field = objectOf(schema)
  const branches = Array.isArray(field['anyOf'])
    ? field['anyOf'].map(objectOf)
    : [field]
  expect(branches.some((branch) => branch['type'] === 'null')).toBe(
    expected.isNullable,
  )
  const actual = objectOf(branches.find((branch) => branch['type'] !== 'null'))
  if (expected.reference) {
    expect(actual['$ref']).toBe(`#/components/schemas/${expected.reference}`)
  } else {
    expect(actual['type']).toBe(expected.type)
  }
  expect(actual['format']).toBe(expected.format)
  if (expected.itemsReference) {
    expect(readAt(actual, ['items', '$ref'])).toBe(
      `#/components/schemas/${expected.itemsReference}`,
    )
  }
  if (expected.valuesReference) {
    expect(readAt(actual, ['additionalProperties', '$ref'])).toBe(
      `#/components/schemas/${expected.valuesReference}`,
    )
  }
}

// 待核对的规范名称与字段契约列表
const SHAPES: ReadonlyArray<readonly [string, Record<string, WireField>]> = [
  ['CommandFailureOut', FAILURE],
  ['DeploymentSwitchOut', SWITCH],
  ['ModelingCommandOut', COMMAND],
  ['ModelingDeletionDeploymentOut', DELETION_DEPLOYMENT],
  ['ModelingDeletionImpactOut', DELETION_IMPACT],
  ['ModelingDeletionIn', DELETION_INPUT],
]

const COMMANDS_PATH = '/api/v1/platform/modeling-commands' // 建模命令集合端点路径
const DEPLOYMENT_PATH = '/api/v1/platform/modeling-deployments/{deployment_id}' // 单个部署资源端点路径

/** 校验建模命令与部署切换相关的接口契约。 */
describe('建模命令与部署切换契约', () => {
  /** 校验部署编辑请求中签名变更确认字段可选且默认不确认。 */
  it('部署编辑使用 OpenAPI 的可选布尔确认，缺省时不确认', () => {
    /** 部署更新接口请求体类型。 */
    type Patch = Parameters<typeof updateModelDeployment>[1]
    expectTypeOf<Patch['is_signature_change_confirmed']>().toEqualTypeOf<
      boolean | undefined
    >()
    const body = readAt(SPEC, [
      'paths',
      DEPLOYMENT_PATH,
      'patch',
      'requestBody',
      'content',
      'application/json',
      'schema',
      '$ref',
    ])
    expect(body).toBe('#/components/schemas/ModelDeploymentUpdateIn')
    const schema = readAt(SPEC, [
      'components',
      'schemas',
      'ModelDeploymentUpdateIn',
    ])
    expect(
      readAt(schema, ['properties', 'is_signature_change_confirmed']),
    ).toMatchObject({
      type: 'boolean',
      default: false,
    })
    expect(readAt(schema, ['required']) ?? []).not.toContain(
      'is_signature_change_confirmed',
    )
  })

  /** 校验管理线形与枚举可由规范重复生成且与现有产物一致。 */
  it('管理线形和枚举可由 OpenAPI 重复生成', async () => {
    const execute = promisify(execFile)
    await expect(
      execute(
        'uv',
        [
          'run',
          '--no-sync',
          'python',
          '-m',
          'scripts.export_modeling_management_types',
          '--check',
        ],
        { cwd: dirname(SPEC_PATH), timeout: 60_000 },
      ),
    ).resolves.toMatchObject({ stdout: '' })
  }, 60_000)

  /** 校验各资源模型的字段集合、必填项、可空性与类型一致。 */
  it.each(SHAPES)('%s 的键、必填、可空性及字段类型一致', (name, fields) => {
    const schema = readAt(SPEC, ['components', 'schemas', name])
    const properties = objectOf(readAt(schema, ['properties']))
    expect(Object.keys(properties).sort()).toEqual(Object.keys(fields).sort())
    const required = readAt(schema, ['required'])
    if (!Array.isArray(required)) throw new Error('缺少必填字段清单')
    expect([...required].sort()).toEqual(
      Object.entries(fields)
        .filter(([, field]) => field.isRequired)
        .map(([key]) => key)
        .sort(),
    )
    for (const [key, expected] of Object.entries(fields)) {
      checkField(properties[key], expected)
    }
  })

  /** 校验每个命令操作取值均在规范出参枚举中声明。 */
  it.each(MODELING_COMMAND_OPERATIONS)(
    '%s 操作值在 OpenAPI 命令出参中声明',
    (operation) => {
      expect(
        readAt(SPEC, [
          'components',
          'schemas',
          'ModelingCommandOut',
          'properties',
          'operation',
          'enum',
        ]),
      ).toContain(operation)
    },
  )

  /** 校验命令操作与状态枚举与查询参数及出参定义一致。 */
  it('操作和状态与查询参数及命令出参一致', () => {
    expectTypeOf<
      ModelingCommand['operation']
    >().toEqualTypeOf<ModelingCommandOperation>()
    expectTypeOf<
      ModelingCommand['state']
    >().toEqualTypeOf<ModelingCommandState>()
    const properties = [
      'components',
      'schemas',
      'ModelingCommandOut',
      'properties',
    ]
    expect(readAt(SPEC, [...properties, 'operation', 'enum'])).toEqual([
      ...MODELING_COMMAND_OPERATIONS,
    ])
    expect(readAt(SPEC, [...properties, 'state', 'enum'])).toEqual([
      ...MODELING_COMMAND_STATES,
    ])
    const parameters = readAt(SPEC, [
      'paths',
      COMMANDS_PATH,
      'get',
      'parameters',
    ])
    if (!Array.isArray(parameters)) throw new Error('缺少命令查询参数')
    const operation = parameters
      .map(objectOf)
      .find((item) => item['name'] === 'operation')
    expect(readAt(operation, ['schema', 'enum'])).toEqual([
      ...MODELING_COMMAND_OPERATIONS,
    ])
    expect(
      parameters
        .map(objectOf)
        .find((item) => item['name'] === 'Idempotency-Key'),
    ).toMatchObject({ in: 'header', required: true })
  })

  /** 校验各建模管理端点返回对应的规范响应信封。 */
  it.each([
    [COMMANDS_PATH, 'get', 'ApiResponse_ModelingCommandOut_'],
    [`${COMMANDS_PATH}/{command_id}`, 'get', 'ApiResponse_ModelingCommandOut_'],
    [`${DEPLOYMENT_PATH}:switch`, 'post', 'ApiResponse_ModelDeploymentOut_'],
    [`${DEPLOYMENT_PATH}:rollback`, 'post', 'ApiResponse_ModelDeploymentOut_'],
    [
      `${DEPLOYMENT_PATH}/switches`,
      'get',
      'ApiResponse_CursorPage_DeploymentSwitchOut__',
    ],
    [
      '/api/v1/platform/modeling-instances/{instance_id}:archive',
      'post',
      'ApiResponse_ModelingInstanceOut_',
    ],
    [
      '/api/v1/platform/modeling-instances/{instance_id}:restore',
      'post',
      'ApiResponse_ModelingInstanceOut_',
    ],
    [
      '/api/v1/platform/modeling-model-versions/{version_id}:archive',
      'post',
      'ApiResponse_ModelVersionOut_',
    ],
    [
      '/api/v1/platform/modeling-model-versions/{version_id}:restore',
      'post',
      'ApiResponse_ModelVersionOut_',
    ],
    [
      '/api/v1/platform/modeling-model-versions/{version_id}/deployments',
      'get',
      'ApiResponse_CursorPage_ModelDeploymentOut__',
    ],
  ])('%s %s 读取真实响应资源', (path, method, response) => {
    expect(
      readAt(SPEC, [
        'paths',
        path,
        method,
        'responses',
        '200',
        'content',
        'application/json',
        'schema',
        '$ref',
      ]),
    ).toBe(`#/components/schemas/${response}`)
  })
})
