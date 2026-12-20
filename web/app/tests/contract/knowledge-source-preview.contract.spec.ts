/** @fileoverview 平台来源试读的请求、样例和空结果与知识库契约一致。 */
import type {
  PlatformSourceConfig,
  PlatformSourcePreview,
  PlatformSourcePreviewSample,
} from '@dt/contracts'
import { expect, it } from 'vitest'
import specification from '../../../../server/services/ai-server/knowledge/openapi.json'

const config = {
  path: true,
  id_field: true,
  title_field: true,
  page_param: true,
  size_param: true,
} satisfies Required<Record<keyof PlatformSourceConfig, true>>
const sample = {
  id: true,
  title: true,
  is_title_fallback: true,
} satisfies Record<keyof PlatformSourcePreviewSample, true>
const preview = { sample: true } satisfies Record<
  keyof PlatformSourcePreview,
  true
>

/** 验证平台来源预览请求、样例与空结果字段符合知识库契约。 */
it('知识库来源预览与 AI 服务契约一致', () => {
  const schemas = specification.components.schemas
  expect(schemas.PlatformSourceConfig.required).toEqual(['path'])
  for (const [name, fields] of [
    ['PlatformSourceConfig', config],
    ['PlatformSourcePreviewSample', sample],
    ['PlatformSourcePreview', preview],
  ] as const) {
    expect(Object.keys(schemas[name].properties).sort()).toEqual(
      Object.keys(fields).sort(),
    )
  }
  expect(schemas.PlatformSourcePreview.properties.sample.anyOf).toEqual([
    { $ref: '#/components/schemas/PlatformSourcePreviewSample' },
    { type: 'null' },
  ])
})

/** 验证试读接口仅接收平台来源配置并返回试读结果。 */
it('试读只提交平台来源配置，成功响应只包含试读结果', () => {
  const route =
    specification.paths[
      '/api/v1/knowledge/knowledge-bases/{base_id}/sources:preview'
    ].post
  expect(route.requestBody.content['application/json'].schema.$ref).toBe(
    '#/components/schemas/PlatformSourceConfig',
  )
  expect(
    route.responses['200'].content['application/json'].schema.$ref,
  ).toContain('PlatformSourcePreview')
})
