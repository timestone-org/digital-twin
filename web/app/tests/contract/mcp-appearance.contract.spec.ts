/** @fileoverview 把属性面板的标签、范围、缺省提示、主题与画布背景定义同步给 MCP。 */
import { join } from 'node:path'
import { listThemes } from '@dt/tokens'
import { expect, it } from 'vitest'
import {
  BARE_HIDDEN_KEYS,
  CARD_COMMON_FIELDS,
  CARD_FIELD_GROUPS,
} from '@/features/dashboard/cardStyleFields'
import { BACKGROUND_OPTIONS } from '@/features/dashboard/useDashboardTheme'

/** 验证导出的外观字段快照与编辑器字段、主题及背景定义一致。 */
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
    themes: listThemes().map(({ id, name, mode }) => ({ id, name, mode })),
    backgrounds: BACKGROUND_OPTIONS.map(({ value, label }) => ({
      value,
      label,
    })),
  }
  await expect(JSON.stringify(fields, null, 2) + '\n').toMatchFileSnapshot(path)
})
