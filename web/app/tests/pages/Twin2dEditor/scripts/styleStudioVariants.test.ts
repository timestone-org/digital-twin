/**
 * @fileoverview 样式工作台变体录制纯算子 `styleStudioVariants` 单测：覆盖可读标签、
 * 预览态联动、基准/补丁合并、四类图元最小差集提取、空补丁自动清理及整树 diff 回写。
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

describe('styleStudioVariants 变体录制纯算子', () => {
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

    // 相同值（深拷贝）应产出空补丁
    expect(diffPrimToPatch(box, { ...box, fills: [...box.fills] })).toEqual({})
    // 跨 kind 保护
    expect(diffPrimToPatch(box, vec)).toEqual({})
    // box 差异（不含 children）
    expect(
      diffPrimToPatch(box, {
        ...box,
        opacity: 0.5,
        clip: !box.clip,
        children: [],
      }),
    ).toEqual({ opacity: 0.5, clip: !box.clip })
    // vec 差异
    expect(diffPrimToPatch(vec, { ...vec, stretch: !vec.stretch })).toEqual({
      stretch: !vec.stretch,
    })
    // ico 差异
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
    // txt 差异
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

  it('withVariantPrimPatch 与 diffPrimsToVariant 写出最小补丁并在还原后自动删键', () => {
    const style = makeStyle()
    const variant = style.variants[0]
    if (variant === undefined) throw new Error('缺少变体')

    expect(patchedPrimKeys(null, 'box1')).toEqual([])
    expect(patchedPrimKeys(variant, 'box1')).toEqual(['opacity'])
    expect(patchedPrimIds(null).size).toBe(0)
    expect([...patchedPrimIds(variant)]).toEqual(['box1'])

    // 还原到与基准一致时自动删除 patch 条目
    const cleared = withVariantPrimPatch(variant, 'box1', {})
    expect('box1' in cleared.patch).toBe(false)
    expect(withVariantPrimPatch(cleared, 'box1', {})).toBe(cleared)

    // 整树 diff（含子树 txt1 与顶层 box1）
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
    // 基准图元保持零变动
    expect(style.prims[0]?.at).toMatchObject({ kind: 'abs', left: 10, top: 10 })
  })
})
