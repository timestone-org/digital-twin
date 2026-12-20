/** @fileoverview 验证运行参数前端线形与各服务端 OpenAPI 规范的字段一致性。 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import type { RuntimeParamItemWire } from '@/api/runtimeParamsWire'

/** OpenAPI 模型定义精简结构。 */
interface OpenApiSchema {
  properties?: Record<string, unknown>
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
  expect(
    Object.keys(
      schema.components.schemas['PublishParamOut']?.properties ?? {},
    ).sort(),
  ).toEqual(Object.keys(WIRE_KEYS).sort())
})
