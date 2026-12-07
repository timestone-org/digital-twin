/** @fileoverview 把属性面板的标签、范围、缺省提示及适用条件同步给 MCP。 */
import { join } from 'node:path'
import { expect, it } from 'vitest'
import {
  BARE_HIDDEN_KEYS,
  CARD_COMMON_FIELDS,
  CARD_FIELD_GROUPS,
} from '@/features/dashboard/cardStyleFields'

it('外观手册与编辑器共享字段定义', async () => {
  const path = join(
    process.cwd(),
    '../server/services/platform-server/src/platform_server/apps/mcp/appearance_fields.json',
  )
  const fields = {
    common: CARD_COMMON_FIELDS,
    groups: CARD_FIELD_GROUPS,
    bareHidden: [...BARE_HIDDEN_KEYS],
    glassVisible: ['bg', 'backdropBlur'],
  }
  await expect(JSON.stringify(fields, null, 2) + '\n').toMatchFileSnapshot(path)
})
