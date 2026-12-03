/** @fileoverview 逐算子结果契约保留运行覆盖、指标和评估样本证据。 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'

interface Schema {
  required?: string[]
  properties?: Record<string, unknown>
}

const spec = JSON.parse(
  readFileSync(
    join(
      process.cwd(),
      '..',
      'server',
      'services',
      'platform-server',
      'openapi.json',
    ),
    'utf8',
  ),
) as { components: { schemas: Record<string, Schema> } }

const fields = {
  RunOperatorResultsOut: [
    'run_id',
    'pipeline_id',
    'status',
    'row_count',
    'is_source_truncated',
    'steps',
  ],
  OperatorResultOut: [
    'node_id',
    'operator',
    'alias',
    'ordinal',
    'status',
    'duration_ms',
    'has_preview',
    'is_preview_truncated',
    'is_metrics_truncated',
    'evaluation_sample_key',
    'failure_category',
    'metrics',
  ],
}

it.each(Object.entries(fields))('%s 保留逐算子结果契约', (name, keys) => {
  const schema = spec.components.schemas[name]
  const expected = [...keys].sort()
  expect(Object.keys(schema?.properties ?? {}).sort()).toEqual(expected)
  expect([...(schema?.required ?? [])].sort()).toEqual(expected)
})

it('旧评估记录可以没有样本证明', () => {
  expect(
    spec.components.schemas['OperatorResultOut']?.properties?.[
      'evaluation_sample_key'
    ],
  ).toMatchObject({ anyOf: expect.arrayContaining([{ type: 'null' }]) })
})

it('整轮结果包含具名算子记录', () => {
  expect(
    spec.components.schemas['RunOperatorResultsOut']?.properties?.['steps'],
  ).toMatchObject({
    type: 'array',
    items: { $ref: '#/components/schemas/OperatorResultOut' },
  })
})
