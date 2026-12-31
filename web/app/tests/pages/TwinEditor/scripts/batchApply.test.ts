/** @fileoverview 批量配置与绑定写回测试，验证仅在发生变更时记录撤销帧并返回变更计数。 */
import { normalizeTwinConfig } from '@dt/twin-config'
import { describe, expect, it } from 'vitest'

import { createBinding } from '@/features/dashboard/editorDoc'
import {
  applyBatchBindings,
  applyBatchConfig,
} from '@/pages/TwinEditor/scripts/batchApply'
import { createTwinDoc } from '@/pages/TwinEditor/scripts/twinDoc'

// 测试用默认孪生配置
const CONFIG = normalizeTwinConfig({
  parts: [
    { id: 'a', name: '泵' },
    { id: 'b', name: '阀' },
  ],
})

/** 验证批量写回配置时的计数与撤销记录行为。 */
describe('批量写回配置', () => {
  /** 验证配置变更时返回受影响部件数并写入撤销帧。 */
  it('数出真正变了的部件并写成一帧', () => {
    const doc = createTwinDoc({ config: CONFIG, bindings: [] })
    const next = normalizeTwinConfig({
      parts: [
        { id: 'a', name: '泵' },
        { id: 'b', name: '新阀' },
      ],
    })

    expect(applyBatchConfig(doc, next)).toBe(1)
    expect(doc.config.value.parts[1]?.name).toBe('新阀')
    expect(doc.canUndo.value).toBe(true)
  })

  /** 验证配置未变更时返回 0 且不写入撤销帧。 */
  it('一个都没变就不写', () => {
    const doc = createTwinDoc({ config: CONFIG, bindings: [] })

    expect(applyBatchConfig(doc, CONFIG)).toBe(0)
    expect(doc.canUndo.value).toBe(false)
  })
})

/** 验证批量替换绑定时的计数与撤销记录行为。 */
describe('批量替换绑定', () => {
  const binding = {
    ...createBinding('n', 'partValues[0].value'),
    sourceKind: 'opcua' as const,
    nodeKey: 's:old',
  }

  /** 验证仅统计点位实际发生替换的绑定数量。 */
  it('只数点位真正换了的那几条', () => {
    const doc = createTwinDoc({ config: CONFIG, bindings: [binding] })

    expect(applyBatchBindings(doc, [{ ...binding, nodeKey: 's:new' }])).toBe(1)
    expect(doc.bindings.value[0]?.nodeKey).toBe('s:new')
  })

  /** 验证绑定未发生替换时返回 0 且不写入撤销帧。 */
  it('一条都没换就不写', () => {
    const doc = createTwinDoc({ config: CONFIG, bindings: [binding] })

    expect(applyBatchBindings(doc, [binding])).toBe(0)
    expect(doc.canUndo.value).toBe(false)
  })
})
