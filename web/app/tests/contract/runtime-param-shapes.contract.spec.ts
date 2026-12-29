/** @fileoverview 验证运行参数前端线形与各服务端 OpenAPI 规范的字段一致性。 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  RUNTIME_PARAM_DANGERS,
  RUNTIME_PARAM_KINDS,
  RUNTIME_PARAM_TIERS,
} from '@dt/contracts'
import type { RuntimeParamItemWire } from '@/api/runtimeParamsWire'

/** OpenAPI 字段属性精简结构。 */
interface OpenApiProperty {
  enum?: readonly unknown[]
  const?: unknown
  anyOf?: readonly OpenApiProperty[]
}

/** OpenAPI 模型定义精简结构。 */
interface OpenApiSchema {
  properties?: Record<string, OpenApiProperty>
}

/**
 * 提取 OpenAPI 属性及其联合分支中声明的全部字符串字面量。
 * @param property OpenAPI 字段属性定义
 */
function stringLiteralsOf(property: OpenApiProperty | undefined): string[] {
  if (property === undefined) return []
  const found: string[] = []
  if (typeof property.const === 'string') found.push(property.const)
  if (property.enum !== undefined) {
    for (const item of property.enum) {
      if (typeof item === 'string') found.push(item)
    }
  }
  if (property.anyOf !== undefined) {
    for (const branch of property.anyOf) {
      found.push(...stringLiteralsOf(branch))
    }
  }
  return found
}

/**
 * 校验运行参数出参中的控件类型、生效档位与危险方向枚举均为前端契约子集。
 * @param fields OpenAPI 模型字段表
 */
function expectClosedLiterals(
  fields: Record<string, OpenApiProperty> | undefined,
): void {
  const kinds = stringLiteralsOf(fields?.kind)
  const tiers = stringLiteralsOf(fields?.tier)
  const dangers = stringLiteralsOf(fields?.danger)
  expect(kinds.length).toBeGreaterThan(0)
  expect(tiers.length).toBeGreaterThan(0)
  for (const kind of kinds) expect(RUNTIME_PARAM_KINDS).toContain(kind)
  for (const tier of tiers) expect(RUNTIME_PARAM_TIERS).toContain(tier)
  for (const danger of dangers) expect(RUNTIME_PARAM_DANGERS).toContain(danger)
}

// platform-server OpenAPI 规范文件路径
const SPEC_PATH = join(
  process.cwd(),
  '..',
  'server',
  'services',
  'platform-server',
  'openapi.json',
)

const spec = JSON.parse(readFileSync(SPEC_PATH, 'utf8')) as {
  components: { schemas: Record<string, OpenApiSchema> }
}

/** 对象属性键集合的类型映射。 */
type Keys<T> = Record<keyof T, true>

// 运行参数线形字段集合
const WIRE_KEYS = {
  section: true,
  key: true,
  env_name: true,
  write_code: true,
  label: true,
  hint: true,
  kind: true,
  unit: true,
  step: true,
  minimum: true,
  maximum: true,
  tier: true,
  danger: true,
  value: true,
  default_value: true,
  previous_value: true,
  is_overridden: true,
  updated_by: true,
  updated_by_name: true,
  updated_at: true,
} satisfies Keys<RuntimeParamItemWire>

/** 校验运行参数前端线形与 platform 规范一致。 */
describe('运行参数线形与 openapi 一致', () => {
  /** 校验运行参数项字段集合与规范出参一致。 */
  it('RuntimeParamItemWire 的键与 RuntimeParamOut 逐字相等', () => {
    const schema = spec.components.schemas['RuntimeParamOut']
    expect(schema).toBeDefined()
    const declared = Object.keys(schema?.properties ?? {}).sort()
    const expected = Object.keys(WIRE_KEYS).sort()
    const displayName = schema?.properties?.updated_by_name
    if (displayName === undefined) {
      expect(expected.filter((key) => key !== 'updated_by_name')).toEqual(
        declared,
      )
      return
    }
    expect(expected).toEqual(declared)
    expect(displayName).toMatchObject({
      anyOf: [{ type: 'string' }, { type: 'null' }],
    })
    expectClosedLiterals(schema?.properties)
  })
})

/** 校验助手与知识库服务的运行参数字段集合一致。 */
it.each([
  'ai-server/assistant/openapi.json',
  'ai-server/knowledge/openapi.json',
])('参数列与 %s 一致', (path) => {
  const schema = JSON.parse(
    readFileSync(join(process.cwd(), '..', 'server', 'services', path), 'utf8'),
  ) as typeof spec
  const fields = schema.components.schemas['Item']?.properties
  expect(Object.keys(fields ?? {}).sort()).toEqual(
    Object.keys(WIRE_KEYS).sort(),
  )
  expectClosedLiterals(fields)
})

/** 校验 OPC UA 推送参数字段集合与运行参数一致。 */
it('OPC UA 推送参数与运行参数页面字段一致', () => {
  const schema = JSON.parse(
    readFileSync(
      join(
        process.cwd(),
        '..',
        'server',
        'services',
        'opcua-server',
        'openapi.json',
      ),
      'utf8',
    ),
  ) as typeof spec
  const fields = schema.components.schemas['PublishParamOut']?.properties
  expect(Object.keys(fields ?? {}).sort()).toEqual(
    Object.keys(WIRE_KEYS).sort(),
  )
  expectClosedLiterals(fields)
})
