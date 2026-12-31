/** @fileoverview 验证选点弹窗副标题对可识别槽位与未知槽位的文案生成规则。 */
import { normalizeTwinConfig } from '@dt/twin-config'
import { expect, it } from 'vitest'

import { twinPickLabel } from '@/pages/TwinEditor/scripts/pickLabel'

// 包含部件染色槽位的示例配置
const CONFIG = normalizeTwinConfig({
  parts: [{ id: 'p1', name: 'Tank1', tint: { stops: [] } }],
})

/** 验证已知部件槽位拼出槽名、实体名与读数名。 */
it('拼出槽名、实体名与读数名', () => {
  expect(twinPickLabel(CONFIG, 'partValues[0].value')).toBe(
    '部件状态染色 · Tank1 · 数值 / 状态',
  )
})

/** 验证无法识别的槽位键原样返回。 */
it('认不出的行原样给键，不编一个名字', () => {
  expect(twinPickLabel(CONFIG, 'partValues[9].value')).toBe(
    'partValues[9].value',
  )
})

/** 验证能量流非首子槽位拼出槽名、实体名与子槽名。 */
it('能量流的非首子槽同样拼出槽名、实体名与子槽名', () => {
  const flowConfig = normalizeTwinConfig({
    flows: [{ id: 'f1', name: '冷媒主路' }],
  })
  expect(twinPickLabel(flowConfig, 'flowValues[0].active')).toBe(
    '能量流 · 冷媒主路 · 激活',
  )
})
