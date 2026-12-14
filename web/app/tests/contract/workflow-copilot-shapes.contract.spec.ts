/** @fileoverview 工作流提案接口的字段与可空性契约。 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type {
  ModelingGraphEdge,
  WorkflowProposalDraft,
  WorkflowProposalGraph,
  WorkflowProposalMessage,
  WorkflowProposalNode,
  WorkflowProposalRequest,
  WorkflowProposalResponse,
  WorkflowRunEvidence,
  WorkflowRunStep,
} from '@dt/contracts'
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
      'ai-server',
      'assistant',
      'openapi.json',
    ),
    'utf8',
  ),
) as { components: { schemas: Record<string, Schema> } }
const schemas = spec.components.schemas
type Keys<T> = Record<keyof T, true>

const SHAPES: Record<string, Record<string, true>> = {
  WorkflowProposalIn: {
    pipeline_id: true,
    prompt: true,
    history: true,
    graph: true,
    run_id: true,
    baseline_run_id: true,
  } satisfies Keys<WorkflowProposalRequest>,
  WorkflowProposalOut: {
    reply: true,
    proposal: true,
  } satisfies Keys<WorkflowProposalResponse>,
  WorkflowProposal: {
    nodes: true,
    edges: true,
    summary: true,
    checks: true,
  } satisfies Keys<WorkflowProposalDraft>,
  WorkflowGraph: {
    nodes: true,
    edges: true,
  } satisfies Keys<WorkflowProposalGraph>,
  WorkflowNode: {
    id: true,
    operator: true,
    alias: true,
    config: true,
  } satisfies Keys<WorkflowProposalNode>,
  WorkflowEdge: {
    id: true,
    from_node: true,
    from_port: true,
    to_node: true,
    to_port: true,
  } satisfies Keys<ModelingGraphEdge>,
  WorkflowMessage: {
    role: true,
    text: true,
  } satisfies Keys<WorkflowProposalMessage>,
}

it.each(Object.entries(SHAPES))('%s 字段与必填项匹配', (name, keys) => {
  const expected = Object.keys(keys).sort()
  expect(Object.keys(schemas[name]?.properties ?? {}).sort()).toEqual(expected)
  const required =
    name === 'WorkflowProposalIn'
      ? expected.filter((key) => key !== 'baseline_run_id')
      : expected
  expect([...(schemas[name]?.required ?? [])].sort()).toEqual(required)
})

it('未附运行和仅澄清的回合都用 null 表示', () => {
  expect(schemas['WorkflowProposalIn']?.properties?.['run_id']).toMatchObject({
    anyOf: expect.arrayContaining([{ type: 'null' }]),
  })
  expect(
    schemas['WorkflowProposalOut']?.properties?.['proposal'],
  ).toMatchObject({
    anyOf: expect.arrayContaining([{ type: 'null' }]),
  })
  expect(schemas['WorkflowMessage']?.properties?.['role']).toMatchObject({
    enum: ['user', 'assistant'],
  })
})

it('JsonValue 保留算子 schema 管理的配置', () => {
  expect(schemas['JsonValue']).toEqual({})
  expect(schemas['WorkflowNode']?.properties?.['config']).toMatchObject({
    type: 'object',
    additionalProperties: { $ref: '#/components/schemas/JsonValue' },
  })
})

const platform = JSON.parse(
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

const RUN_SHAPES: Record<string, Record<string, true>> = {
  RunOperatorResultsOut: {
    run_id: true,
    pipeline_id: true,
    status: true,
    row_count: true,
    is_source_truncated: true,
    steps: true,
  } satisfies Keys<WorkflowRunEvidence>,
  OperatorResultOut: {
    node_id: true,
    operator: true,
    alias: true,
    ordinal: true,
    status: true,
    duration_ms: true,
    has_preview: true,
    is_preview_truncated: true,
    is_metrics_truncated: true,
    evaluation_sample_key: true,
    failure_category: true,
    metrics: true,
  } satisfies Keys<WorkflowRunStep>,
}

it.each(Object.entries(RUN_SHAPES))(
  '%s 保留每个算子的对比证据字段',
  (name, fields) => {
    const schema = platform.components.schemas[name]
    const keys = Object.keys(fields).sort()
    expect(Object.keys(schema?.properties ?? {}).sort()).toEqual(keys)
    expect([...(schema?.required ?? [])].sort()).toEqual(keys)
  },
)

it('基准运行可省略，旧评估记录的样本身份可为空', () => {
  expect(
    schemas['WorkflowProposalIn']?.properties?.['baseline_run_id'],
  ).toMatchObject({
    anyOf: expect.arrayContaining([{ type: 'null' }]),
  })
  expect(
    platform.components.schemas['OperatorResultOut']?.properties?.[
      'evaluation_sample_key'
    ],
  ).toMatchObject({
    anyOf: expect.arrayContaining([{ type: 'null' }]),
  })
})
