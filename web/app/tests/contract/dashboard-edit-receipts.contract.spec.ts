/** @fileoverview 锁定结构视图与编辑回执对 Agent 公开的返回字段。 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'

const file = join(
  process.cwd(),
  '..',
  'server',
  'services',
  'platform-server',
  'openapi.json',
)
const spec = JSON.parse(readFileSync(file, 'utf8')) as {
  components: {
    schemas: Record<string, { properties: Record<string, unknown> }>
  }
}
/** 验证结构视图与编辑回执模型的公开字段保持稳定。 */
it.each([
  [
    'DashboardOutline',
    ['id', 'row_version', 'design_width', 'design_height', 'nodes'],
  ],
  [
    'OutlineNode',
    [
      'id',
      'parent_id',
      'client_key',
      'module_type',
      'title',
      'x',
      'y',
      'w',
      'h',
      'z_index',
      'is_visible',
      'binding_count',
    ],
  ],
  [
    'EditReceiptOut',
    [
      'command_id',
      'dashboard_id',
      'base_version',
      'saved_version',
      'node_ids',
      'digest',
      'is_replay',
    ],
  ],
] as const)('%s 的必备出参保持稳定', (name, fields) => {
  expect(
    Object.keys(spec.components.schemas[name]?.properties ?? {}).sort(),
  ).toEqual([...fields].sort())
})
