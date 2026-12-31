/**
 * @fileoverview 验证图元树展平列表、插入落点推导与四类图元初始种子的契约。
 */
import { TWIN_2D_PRIM_KINDS, normalizePrims } from '@dt/twin2d'
import type { Twin2dPrim, Twin2dPrimKind } from '@dt/twin2d'
import { describe, expect, it } from 'vitest'

import {
  TWIN_2D_PRIM_KIND_ICONS,
  TWIN_2D_PRIM_KIND_LABELS,
  TWIN_2D_PRIM_SEEDS,
  twin2dPrimAddAt,
  twin2dPrimRows,
} from '@/pages/Twin2dEditor/scripts/primTreeRows'
import type { Twin2dPrimRow } from '@/pages/Twin2dEditor/scripts/primTreeRows'

// 覆盖嵌套盒、空盒与条件图元的测试树
const PRIMS: readonly Twin2dPrim[] = normalizePrims(
  [
    {
      id: 'a',
      kind: 'box',
      children: [
        { id: 'a1', kind: 'txt', hidden: true },
        { id: 'a2', kind: 'box', children: [] },
      ],
    },
    { id: 'b', kind: 'vec', when: { kind: 'state', state: 'hover' } },
  ],
  0,
)

const ROWS = twin2dPrimRows(PRIMS) // 测试图元树展平后的行列表

/**
 * 按行键查找展平后的树行，缺失时抛出错误。
 * @param key 行键
 */
function rowOf(key: string): Twin2dPrimRow {
  const found = ROWS.find((row) => row.key === key)
  if (found === undefined) throw new Error(`没有 ${key} 这一档`)
  return found
}

/**
 * 归一化指定类型的图元初始种子。
 * @param kind 图元类型
 */
function seedPrim(kind: Twin2dPrimKind): Twin2dPrim {
  const prim = normalizePrims([{ ...TWIN_2D_PRIM_SEEDS[kind], id: 'x' }], 0)[0]
  if (prim === undefined) throw new Error(`${kind} 的种子落不了地`)
  return prim
}

/**
 * 判断归一化后的图元是否具备可见绘制内容。
 * @param prim 归一化后的图元
 */
function paints(prim: Twin2dPrim): boolean {
  if (prim.kind === 'box') return prim.border.width > 0 || prim.fills.length > 0
  if (prim.kind === 'vec') return prim.strokes.length > 0
  if (prim.kind === 'ico') return prim.src.kind !== 'none'
  return prim.src.kind !== 'lit' || prim.src.text !== ''
}

/** 验证图元树展平与插入缝隙生成规则。 */
describe('摊平', () => {
  /** 验证深度优先展平并包含各层尾缝。 */
  it('深度优先按文档序摊开，每一枚前面一道缝、每一层末尾再补一道', () => {
    expect(ROWS.map((row) => row.key)).toEqual([
      'row:a',
      'row:a1',
      'row:a2',
      'end:a2',
      'end:a',
      'row:b',
      'end:',
    ])
  })

  /** 验证空容器盒生成指向第 0 位的尾缝。 */
  it('空盒里也有一道自己的尾缝，落点就是它的第 0 位', () => {
    const tail = rowOf('end:a2')

    expect(tail.hasRow).toBe(false)
    expect(tail.spot).toEqual({ parentId: 'a2', index: 0 })
    expect(tail.depth).toBe(2)
  })

  /** 验证落点索引按移动前序列编号。 */
  it('落点的下标按动之前那张表数，不在这里先减一格', () => {
    expect(rowOf('row:a').spot).toEqual({ parentId: null, index: 0 })
    expect(rowOf('row:b').spot).toEqual({ parentId: null, index: 1 })
    expect(rowOf('end:').spot).toEqual({ parentId: null, index: 2 })
  })

  /** 验证缩进层深从根层 0 开始计算。 */
  it('缩进层深从根层 0 数起', () => {
    expect([rowOf('row:a').depth, rowOf('row:a1').depth]).toEqual([0, 1])
  })

  /** 验证仅容器盒标记为可容纳子节点并报告子项数量。 */
  it('只有盒接得住「拖进来当最后一个子」，并报得出现有几个子', () => {
    expect(rowOf('row:a').isBox).toBe(true)
    expect(rowOf('row:a').childCount).toBe(2)
    expect(rowOf('row:b').isBox).toBe(false)
    expect(rowOf('row:b').childCount).toBe(0)
  })

  /** 验证图元行与尾缝行键使用不同前缀且互不冲突。 */
  it('图元行与尾缝的 key 各带各的前缀，撞不到一起', () => {
    const keys = ROWS.map((row) => row.key)

    expect(new Set(keys).size).toBe(keys.length)
    expect(keys.filter((key) => key.startsWith('row:'))).toHaveLength(4)
  })
})

/** 验证展平行的展示字段内容。 */
describe('行上摆什么', () => {
  /** 验证图元行暴露 ID、类型标签与图标。 */
  it('kind 与 id 都摆出来：id 是补丁与变体的寻址键', () => {
    expect(rowOf('row:b').id).toBe('b')
    expect(rowOf('row:b').kindLabel).toBe(TWIN_2D_PRIM_KIND_LABELS.vec)
    expect(rowOf('row:b').icon).toBe(TWIN_2D_PRIM_KIND_ICONS.vec)
  })

  /** 验证副文案正确呈现隐藏、条件与子项数量状态。 */
  it('隐藏、有条件与子数都写进副名', () => {
    expect(rowOf('row:a1').note).toBe('隐藏')
    expect(rowOf('row:b').note).toBe('有条件')
    expect(rowOf('row:a').note).toBe('2 子')
  })

  /** 验证尾缝行不包含图元属性。 */
  it('尾缝那一档不带图元的任何字段', () => {
    const tail = rowOf('end:')

    expect(tail.id).toBe('')
    expect(tail.note).toBe('')
    expect(tail.isBox).toBe(false)
  })
})

/** 验证新增图元默认插入落点推导。 */
describe('新图元落在哪', () => {
  /** 验证未选中任何图元时落于根层末尾。 */
  it('一枚都没选就落到根层末尾', () => {
    expect(twin2dPrimAddAt(PRIMS, '')).toEqual({
      spot: { parentId: null, index: 2 },
      hint: '新图元落在根层末尾',
    })
  })

  /** 验证选中容器盒时落入其子节点末尾。 */
  it('选中的是盒就落进它末尾', () => {
    expect(twin2dPrimAddAt(PRIMS, 'a').spot).toEqual({
      parentId: 'a',
      index: 2,
    })
  })

  /** 验证选中非容器图元时插在其后同层位置。 */
  it('选中的不是盒就排在它后面，落在它自己那一层', () => {
    expect(twin2dPrimAddAt(PRIMS, 'a1').spot).toEqual({
      parentId: 'a',
      index: 1,
    })
  })

  /** 验证选中 ID 不存在时回退到根层末尾。 */
  it('选中的那一枚已经不在了也落回根层末尾，不指着空处', () => {
    expect(twin2dPrimAddAt(PRIMS, 'gone').spot).toEqual({
      parentId: null,
      index: 2,
    })
  })

  /** 验证提示文案包含目标图元 ID。 */
  it('落点那句话把落在哪说出来', () => {
    expect(twin2dPrimAddAt(PRIMS, 'a').hint).toContain('a')
    expect(twin2dPrimAddAt(PRIMS, 'b').hint).toContain('b')
  })
})

/** 验证四类图元初始种子的完整性。 */
describe('四种种子', () => {
  /** 验证各类种子归一化后保留对应图元类型。 */
  it('每一种都落得了地，kind 就是点的那一种', () => {
    expect(TWIN_2D_PRIM_KINDS.map((kind) => seedPrim(kind).kind)).toEqual([
      ...TWIN_2D_PRIM_KINDS,
    ])
  })

  /** 验证各类种子归一化后均包含可见绘制内容。 */
  it('落地之后都画得出东西来，不是一枚什么都不画的图元', () => {
    const drawn = TWIN_2D_PRIM_KINDS.map((kind) => paints(seedPrim(kind)))

    expect(drawn).toEqual([true, true, true, true])
  })

  /** 验证图标种子使用已登记的命名图标源。 */
  it('图标那一枚给的是登记过的图标名，不是空档', () => {
    const prim = seedPrim('ico')

    expect(prim.kind === 'ico' && prim.src.kind === 'name').toBe(true)
  })
})
