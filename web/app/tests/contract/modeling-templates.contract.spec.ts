/** @fileoverview 模板建模生成线形与 OpenAPI 逐字段一致。 */
import type {
  ModelingConfiguration,
  ModelingConfigurationDetail,
  ModelingInstance,
  ModelingParameterNode,
  ModelingTemplate,
} from '@dt/contracts'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { MODELING_TASKS } from '@dt/contracts'

const spec: {
  components: {
    schemas: Record<string, { properties?: Record<string, unknown> }>
  }
} = JSON.parse(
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
)
const pairs = [
  [
    'ModelingConfiguration',
    { nodes: true } satisfies Record<keyof ModelingConfiguration, true>,
  ],
  [
    'ModelingConfigurationOut',
    {
      configuration: true,
      json_schema: true,
      nodes: true,
      instance: true,
    } satisfies Record<keyof ModelingConfigurationDetail, true>,
  ],
  [
    'ModelingParameterNodeOut',
    {
      id: true,
      alias: true,
      operator: true,
      config: true,
      known_columns: true,
    } satisfies Record<keyof ModelingParameterNode, true>,
  ],
  [
    'ModelingTemplateOut',
    {
      id: true,
      pipeline_id: true,
      code: true,
      name: true,
      description: true,
      version: true,
      node_count: true,
      task: true,
      is_enabled: true,
      created_by_name: true,
      created_at: true,
      updated_at: true,
    } satisfies Record<keyof ModelingTemplate, true>,
  ],
  [
    'ModelingInstanceOut',
    {
      id: true,
      code: true,
      name: true,
      description: true,
      template_id: true,
      template_name: true,
      template_version: true,
      task: true,
      revision: true,
      archived_at: true,
      latest_run: true,
      created_at: true,
      updated_at: true,
    } satisfies Record<keyof ModelingInstance, true>,
  ],
] as const

/** 校验模板建模相关线形与枚举契约。 */
describe('模板与实例契约', () => {
  /** 校验模板关联的来源工作流字段允许为空。 */
  it('模板来源工作流可为空，保留独立快照身份', () => {
    expect(
      spec.components.schemas['ModelingTemplateOut']?.properties?.[
        'pipeline_id'
      ],
    ).toMatchObject({
      anyOf: [{ type: 'string', format: 'uuid' }, { type: 'null' }],
    })
    const source: ModelingTemplate['pipeline_id'] = null
    expect(source).toBeNull()
  })

  /** 校验模板与实例模型均声明与版本一致的任务类型枚举。 */
  it.each(['ModelingTemplateOut', 'ModelingInstanceOut'])(
    '%s 必需声明与模型版本一致的任务类型',
    (name) => {
      expect(spec.components.schemas[name]).toMatchObject({
        required: expect.arrayContaining(['task']),
        properties: {
          task: { type: 'string', enum: [...MODELING_TASKS].sort() },
        },
      })
    },
  )

  /** 校验各模板建模模型的字段集合与规范一致。 */
  it.each(pairs)('%s 字段一致', (name, fields) => {
    expect(Object.keys(fields).sort()).toEqual(
      Object.keys(spec.components.schemas[name]?.properties ?? {}).sort(),
    )
  })
})
