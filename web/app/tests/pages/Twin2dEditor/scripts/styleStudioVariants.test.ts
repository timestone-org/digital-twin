/**
 * @fileoverview 样式工作台变体录制纯算子的单元测试，覆盖标签、预览联动、补丁合成与差集提取。
 */
import { normalizeNodeStyles } from '@dt/twin2d'
import type { Twin2dNodeStyle, Twin2dVariant } from '@dt/twin2d'
import { describe, expect, it } from 'vitest'

import {
  STUDIO_VARIANT_PRESETS,
  applyRecordingVariantPrims,
  diffPrimToPatch,
  diffPrimsToVariant,
  effectivePrimForVariant,
  patchedPrimIds,
  patchedPrimKeys,
  previewForVariant,
  recordingCanvasStyle,
  variantConditionLabel,
  variantDisplayLabel,
  withVariantPrimPatch,
} from '@/pages/Twin2dEditor/scripts/styleStudioVariants'

/** 构造包含多类图元与示例变体的测试节点样式。 */
function makeStyle(): Twin2dNodeStyle {
  const one = normalizeNodeStyles([
    {
      id: 'rec-demo',
      name: '录制示例',
      size: { w: 120, h: 80 },
      prims: [
        {
          id: 'box1',
          kind: 'box',
          at: { kind: 'abs', left: 10, top: 10 },
          size: { w: 60, h: 40 },
          fills: [{ kind: 'solid', color: '#112233', opacity: 1 }],
          children: [
            {
              id: 'txt1',
              kind: 'txt',
              at: { kind: 'flow' },
              src: { kind: 'lit', text: '正常' },
            },
          ],
        },
        {
          id: 'vec1',
          kind: 'vec',
          at: { kind: 'abs', left: 70, top: 10 },
          size: { w: 20, h: 20 },
          shape: { kind: 'circle', cx: 10, cy: 10, r: 8 },
        },
        {
          id: 'ico1',
          kind: 'ico',
          at: { kind: 'anchor', anchor: 'tr', dx: 0, dy: 0 },
          size: { w: 16, h: 16 },
          src: { kind: 'name', name: 'sun' },
          color: 'currentColor',
        },
      ],
      variants: [
        {
          id: 'v-alarm',
          when: { kind: 'status', in: ['alarm'] },
          rootPatch: { lift: 2, borderColor: 'var(--state-danger)' },
          patch: {
            box1: { opacity: 0.7 },
          },
        },
      ],
    },
  ])[0]
  if (one === undefined) throw new Error('构造录制示例样式失败')
  return one
}

/** 验证变体录制纯算子的标签生成、预览同步与补丁计算契约。 */
describe('styleStudioVariants 变体录制纯算子', () => {
  /** 验证预置变体与各类条件均生成可读标签。 */
  it('预置变体模板与七类条件均产出可读标签', () => {
    expect(STUDIO_VARIANT_PRESETS.length).toBeGreaterThanOrEqual(5)
    expect(
      variantConditionLabel({ kind: 'status', in: ['alarm', 'warning'] }),
    ).toBe('报警/告警')
    expect(variantConditionLabel({ kind: 'status', in: [] })).toBe('状态(空)')
    expect(variantConditionLabel({ kind: 'state', state: 'hover' })).toBe(
      '悬停',
    )
    expect(
      variantConditionLabel({
        kind: 'slot',
        slot: 'temp',
        op: 'gte',
        value: 80,
        value2: null,
      }),
    ).toBe('temp ≥ 80')
    expect(
      variantConditionLabel({ kind: 'has', slots: ['a', 'b'], mode: 'any' }),
    ).toBe('有槽(2)')
    expect(
      variantConditionLabel({ kind: 'tag', key: 'kind', in: ['hx'] }),
    ).toBe('kind=hx')
    expect(
      variantConditionLabel({
        kind: 'field',
        field: 'badge',
        test: 'present',
        in: [],
      }),
    ).toBe('有角标')
    expect(
      variantConditionLabel({
        kind: 'field',
        field: 'labelPos',
        test: 'in',
        in: ['left'],
      }),
    ).toBe('名称=左')
    expect(
      variantConditionLabel({
        kind: 'not',
        of: { kind: 'status', in: ['offline'] },
      }),
    ).toBe('非(离线)')
  })

  /** 验证变体条件到预览状态与交互态的映射行为。 */
  it('previewForVariant 按变体条件自动同步模拟状态与交互态', () => {
    const base: Twin2dVariant = {
      id: 'v',
      when: { kind: 'status', in: ['alarm'] },
      patch: {},
      rootPatch: {},
    }
    expect(variantDisplayLabel(base)).toBe('报警')
    expect(previewForVariant(base)).toEqual({ status: 'alarm', states: [] })
    expect(
      previewForVariant({ ...base, when: { kind: 'state', state: 'hover' } }),
    ).toEqual({ status: '', states: ['hover'] })
    expect(
      previewForVariant({
        ...base,
        when: { kind: 'not', of: { kind: 'status', in: ['online'] } },
      }),
    ).toEqual({ status: 'offline', states: [] })
    expect(
      previewForVariant({
        ...base,
        when: { kind: 'slot', slot: 'p', op: 'gt', value: 10, value2: null },
      }),
    ).toEqual({ status: '', states: [] })
  })

  /** 验证变体补丁合成临时画布样式时保持基准样式不变。 */
  it('recordingCanvasStyle 与 effectivePrimForVariant 按变体补丁合成画布临时样式且不改基准', () => {
    const style = makeStyle()
    const variant = style.variants[0]
    if (variant === undefined) throw new Error('缺少变体')

    const canvasStyle = recordingCanvasStyle(style, variant)
    expect(canvasStyle.prims[0]?.opacity).toBe(0.7)
    expect(style.prims[0]?.opacity).toBe(1)
    expect(canvasStyle.variants).toHaveLength(1)
    expect(canvasStyle.variants[0]?.rootPatch).toEqual(variant.rootPatch)

    const mergedPrims = applyRecordingVariantPrims(style.prims, variant)
    expect(mergedPrims[0]?.opacity).toBe(0.7)

    const baseIco = style.prims[2]
    if (baseIco === undefined) throw new Error('缺少 ico')
    expect(effectivePrimForVariant(baseIco, undefined)).toBe(baseIco)
    expect(effectivePrimForVariant(baseIco, { color: 'red' })).toMatchObject({
      id: 'ico1',
      color: 'red',
    })
  })

  /** 验证四类图元补丁差集仅输出发生变化的字段。 */
  it('diffPrimToPatch 覆盖 box/vec/ico/txt 四类图元并只输出真实差异键', () => {
    const style = makeStyle()
    const box = style.prims[0]
    const vec = style.prims[1]
    const ico = style.prims[2]
    if (
      box === undefined ||
      box.kind !== 'box' ||
      vec === undefined ||
      vec.kind !== 'vec' ||
      ico === undefined ||
      ico.kind !== 'ico'
    ) {
      throw new Error('图元缺失')
    }
    const txt = box.children[0]
    if (txt === undefined || txt.kind !== 'txt') throw new Error('txt 缺失')

    expect(diffPrimToPatch(box, { ...box, fills: [...box.fills] })).toEqual({})
    expect(diffPrimToPatch(box, vec)).toEqual({})
    expect(
      diffPrimToPatch(box, {
        ...box,
        opacity: 0.5,
        clip: !box.clip,
        children: [],
      }),
    ).toEqual({ opacity: 0.5, clip: !box.clip })
    expect(diffPrimToPatch(vec, { ...vec, stretch: !vec.stretch })).toEqual({
      stretch: !vec.stretch,
    })
    expect(
      diffPrimToPatch(ico, {
        ...ico,
        color: 'var(--state-danger)',
        src: { kind: 'name', name: 'moon' },
      }),
    ).toEqual({
      color: 'var(--state-danger)',
      src: { kind: 'name', name: 'moon' },
    })
    expect(
      diffPrimToPatch(txt, {
        ...txt,
        src: { kind: 'lit', text: '报警' },
        nowrap: !txt.nowrap,
      }),
    ).toEqual({
      src: { kind: 'lit', text: '报警' },
      nowrap: !txt.nowrap,
    })
  })

  /** 验证补丁写入、空补丁移除与整树回写均保持基准图元不变。 */
  it('withVariantPrimPatch 与 diffPrimsToVariant 写出最小补丁并在还原后自动删键', () => {
    const style = makeStyle()
    const variant = style.variants[0]
    if (variant === undefined) throw new Error('缺少变体')

    expect(patchedPrimKeys(null, 'box1')).toEqual([])
    expect(patchedPrimKeys(variant, 'box1')).toEqual(['opacity'])
    expect(patchedPrimIds(null).size).toBe(0)
    expect([...patchedPrimIds(variant)]).toEqual(['box1'])

    const cleared = withVariantPrimPatch(variant, 'box1', {})
    expect('box1' in cleared.patch).toBe(false)
    expect(withVariantPrimPatch(cleared, 'box1', {})).toBe(cleared)

    const canvasStyle = recordingCanvasStyle(style, variant)
    const editedBox = canvasStyle.prims[0]
    if (editedBox === undefined || editedBox.kind !== 'box') {
      throw new Error('缺少 box1')
    }
    const editedTxt = editedBox.children[0]
    if (editedTxt === undefined || editedTxt.kind !== 'txt') {
      throw new Error('缺少 txt1')
    }
    const editedPrims = [
      {
        ...editedBox,
        at:
          editedBox.at.kind === 'abs'
            ? { ...editedBox.at, left: 30, top: 10 }
            : editedBox.at,
        children: [
          { ...editedTxt, src: { kind: 'lit' as const, text: '告急' } },
        ],
      },
      ...canvasStyle.prims.slice(1),
    ]
    const nextVariant = diffPrimsToVariant(style.prims, editedPrims, variant)
    expect(nextVariant.patch.box1).toMatchObject({
      at: { kind: 'abs', left: 30, top: 10 },
      opacity: 0.7,
    })
    expect(nextVariant.patch.txt1).toEqual({
      src: { kind: 'lit', text: '告急' },
    })
    expect(style.prims[0]?.at).toMatchObject({ kind: 'abs', left: 10, top: 10 })
  })
})
