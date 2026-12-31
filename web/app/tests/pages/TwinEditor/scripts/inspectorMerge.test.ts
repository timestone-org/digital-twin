/** @fileoverview 检查器写入合并键测试，验证同实体同字段合并以及增删重排不合并的行为。 */
import { normalizeTwinConfig } from '@dt/twin-config'
import { describe, expect, it } from 'vitest'

import { inspectorMergeKey } from '@/pages/TwinEditor/scripts/inspectorMerge'

// 测试用默认孪生配置
const CONFIG = normalizeTwinConfig({
  anchors: [{ id: 'a1' }, { id: 'a2' }],
  panels: [{ id: 'p1', fields: [{ key: 'temp', label: '温度' }] }],
})

/** 验证 inspectorMergeKey 的合并键生成与结构性变更不合并规则。 */
describe('inspectorMergeKey', () => {
  /** 验证同一实体的同一字段变更生成相同的合并键。 */
  it('同一个实体的同一个字段给同一个键', () => {
    const first = inspectorMergeKey(CONFIG, {
      anchors: CONFIG.anchors.map((item, index) =>
        index === 0 ? { ...item, name: '甲' } : item,
      ),
    })
    const second = inspectorMergeKey(CONFIG, {
      anchors: CONFIG.anchors.map((item, index) =>
        index === 0 ? { ...item, name: '甲乙' } : item,
      ),
    })

    expect(first).not.toBeNull()
    expect(second).toBe(first)
  })

  /** 验证单例配置段按修改字段生成不同的合并键。 */
  it('单例段按改到的字段出键', () => {
    const scale = inspectorMergeKey(CONFIG, {
      model: { ...CONFIG.model, scale: 2 },
    })
    const position = inspectorMergeKey(CONFIG, {
      model: { ...CONFIG.model, position: [1, 0, 0] },
    })

    expect(scale).toContain('model:scale')
    expect(position).not.toBe(scale)
  })

  /** 验证实体增删与顺序重排不参与合并。 */
  it('增删与重排不合并', () => {
    expect(
      inspectorMergeKey(CONFIG, { anchors: CONFIG.anchors.slice(1) }),
    ).toBeNull()
    expect(
      inspectorMergeKey(CONFIG, { anchors: [...CONFIG.anchors].reverse() }),
    ).toBeNull()
  })

  /** 验证实体子列表增删不合并，而子列表内字段修改仍可合并。 */
  it('实体里的子列表增删不合并，同一子列表里改字段照样合并', () => {
    const panel = CONFIG.panels[0]
    if (panel === undefined) throw new Error('fixture')
    const field = panel.fields[0]
    if (field === undefined) throw new Error('fixture')
    /**
     * 构造替换指定信息牌字段列表的局部配置补丁。
     * @param fields 替换后的字段列表
     */
    const withFields = (fields: typeof panel.fields) => ({
      panels: [{ ...panel, fields }],
    })

    expect(
      inspectorMergeKey(
        CONFIG,
        withFields([...panel.fields, { ...field, key: 'flow' }]),
      ),
    ).toBeNull()
    expect(inspectorMergeKey(CONFIG, withFields([]))).toBeNull()
    expect(
      inspectorMergeKey(CONFIG, {
        roamTour: { ...CONFIG.roamTour, items: ['c1'] },
      }),
    ).toBeNull()
    expect(
      inspectorMergeKey(CONFIG, withFields([{ ...field, label: '罐温' }])),
    ).toBe('inspect|panels:p1:fields')
  })

  /** 验证未产生有效变更时返回 null。 */
  it('什么都没变时给 null', () => {
    expect(inspectorMergeKey(CONFIG, { anchors: CONFIG.anchors })).toBeNull()
    expect(inspectorMergeKey(CONFIG, {})).toBeNull()
  })
})
