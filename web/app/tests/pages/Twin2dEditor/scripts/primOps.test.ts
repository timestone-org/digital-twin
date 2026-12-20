/**
 * @fileoverview 验证图元树查找、深度与成环校验、增删改、复制、同级层序及跨级移动的纯函数契约。
 */
import { TWIN_2D_MAX_PRIM_DEPTH, normalizeTwin2dConfig } from '@dt/twin2d'
import type { Twin2dConfig, Twin2dNodeStyle, Twin2dPrim } from '@dt/twin2d'
import { describe, expect, it } from 'vitest'

import type { Twin2dIdFactory } from '@/pages/Twin2dEditor/scripts/nodeOps'
import {
  addPrim,
  duplicatePrim,
  findTwin2dPrim,
  movePrim,
  orderPrims,
  removePrim,
  twin2dPrimHeight,
  twin2dPrimMoveBlock,
  twin2dPrimSpotBlock,
  updateNodeLayer,
  updatePrim,
} from '@/pages/Twin2dEditor/scripts/primOps'
import type { Twin2dPrimSeed } from '@/pages/Twin2dEditor/scripts/primOps'

/** 创建按调用顺序递增并保留前缀的 ID 工厂。 */
function idSeq(): Twin2dIdFactory {
  let seq = 0
  return (prefix) => {
    seq += 1
    return `${prefix}-${seq}`
  }
}

/**
 * 构造指定层数的嵌套盒图元种子。
 * @param levels 嵌套层数
 */
function tower(levels: number): Twin2dPrimSeed {
  const children = levels > 1 ? [tower(levels - 1)] : []
  return { id: `t${levels}`, kind: 'box', children }
}

/** 构造包含多层图元树与变体补丁的测试配置。 */
function configOf(): Twin2dConfig {
  return normalizeTwin2dConfig({
    styles: [
      {
        id: 'sty',
        prims: [
          {
            id: 'a',
            kind: 'box',
            children: [
              { id: 'a1', kind: 'txt' },
              { id: 'a2', kind: 'box', children: [{ id: 'a2x', kind: 'vec' }] },
            ],
          },
          { id: 'b', kind: 'vec' },
        ],
        variants: [
          {
            id: 'v1',
            when: { kind: 'state', state: 'hover' },
            patch: { a1: { hidden: true } },
          },
        ],
      },
    ],
    nodes: [
      { id: 'n1', styleId: 'sty' },
      { id: 'n2', styleId: 'sty' },
    ],
  })
}

/** 构造首个节点带追加图元的测试配置。 */
function withLayers(): Twin2dConfig {
  return normalizeTwin2dConfig({
    nodes: [
      {
        id: 'n1',
        layers: [
          { id: 'l1', kind: 'txt' },
          { id: 'l2', kind: 'vec' },
        ],
      },
      { id: 'n2' },
    ],
  })
}

/**
 * 提取配置中的首个节点样式，缺失时抛出错误。
 * @param config 画布配置
 */
function styleOf(config: Twin2dConfig): Twin2dNodeStyle {
  const style = config.styles.at(0)
  if (style === undefined) throw new Error('样式不在')
  return style
}

/**
 * 按深度优先顺序展平图元树的 ID 列表。
 * @param prims 图元列表
 */
function idsOf(prims: readonly Twin2dPrim[]): string[] {
  return prims.flatMap((prim) =>
    prim.kind === 'box' ? [prim.id, ...idsOf(prim.children)] : [prim.id],
  )
}

/**
 * 获取配置中首个样式的图元列表。
 * @param config 画布配置
 */
function primsOf(config: Twin2dConfig): readonly Twin2dPrim[] {
  return styleOf(config).prims
}

/**
 * 获取配置中首个节点的追加图元列表。
 * @param config 画布配置
 */
function layersOf(config: Twin2dConfig): readonly Twin2dPrim[] {
  return config.nodes.at(0)?.layers ?? []
}

/** 验证图元树定位与子树高度计算。 */
describe('在树上定位', () => {
  /** 验证根层图元返回深度 0 与空父 ID。 */
  it('根层那一枚的层深是 0', () => {
    const at = findTwin2dPrim(primsOf(configOf()), 'b')

    expect(at?.depth).toBe(0)
    expect(at?.parentId).toBeNull()
    expect(at?.index).toBe(1)
  })

  /** 验证深层图元返回正确的深度、父 ID 与索引。 */
  it('深层那一枚连父与下标一起交出来', () => {
    const at = findTwin2dPrim(primsOf(configOf()), 'a2x')

    expect(at?.depth).toBe(2)
    expect(at?.parentId).toBe('a2')
    expect(at?.index).toBe(0)
  })

  /** 验证目标图元不存在时返回 null。 */
  it('不在就给 null', () => {
    expect(findTwin2dPrim(primsOf(configOf()), '没有这个')).toBeNull()
  })

  /** 验证叶子节点高度为 0 且嵌套盒返回正确子树高度。 */
  it('叶子高 0，套两层的高 2', () => {
    const prims = primsOf(configOf())
    const box = findTwin2dPrim(prims, 'a')?.prim
    const leaf = findTwin2dPrim(prims, 'b')?.prim

    expect(box === undefined ? -1 : twin2dPrimHeight(box)).toBe(2)
    expect(leaf === undefined ? -1 : twin2dPrimHeight(leaf)).toBe(0)
  })
})

/** 验证图元插入落点合法性检查。 */
describe('落点收不收得下', () => {
  /** 验证根层可接受叶子图元插入。 */
  it('根层放一枚叶子放得下', () => {
    const block = twin2dPrimSpotBlock(
      styleOf(configOf()),
      { parentId: null, index: 0 },
      0,
    )

    expect(block).toBe('none')
  })

  /** 验证父级不是盒或不存在时返回 missing。 */
  it('父不是盒、或压根不在，都是落点没了', () => {
    const style = styleOf(configOf())

    expect(twin2dPrimSpotBlock(style, { parentId: 'b', index: 0 }, 0)).toBe(
      'missing',
    )
    expect(
      twin2dPrimSpotBlock(style, { parentId: '没有这个', index: 0 }, 0),
    ).toBe('missing')
  })

  /** 验证嵌套深度恰好达到上限时放行而超出时拒绝。 */
  it('深度按上限算：正好占满收得下，多一层就拦住', () => {
    const style = styleOf(configOf())
    const room = TWIN_2D_MAX_PRIM_DEPTH - 1 - 2

    expect(twin2dPrimSpotBlock(style, { parentId: 'a2', index: 0 }, room)).toBe(
      'none',
    )
    expect(
      twin2dPrimSpotBlock(style, { parentId: 'a2', index: 0 }, room + 1),
    ).toBe('depth')
  })

  /** 验证根层插入同样受最大树深度限制。 */
  it('根层也拦：一棵占满整个上限的树放得下，再高一层不行', () => {
    const style = styleOf(configOf())
    const room = TWIN_2D_MAX_PRIM_DEPTH - 1

    expect(twin2dPrimSpotBlock(style, { parentId: null, index: 0 }, room)).toBe(
      'none',
    )
    expect(
      twin2dPrimSpotBlock(style, { parentId: null, index: 0 }, room + 1),
    ).toBe('depth')
  })
})

/** 验证图元跨级移动拦截规则。 */
describe('搬家拦不拦得住', () => {
  /** 验证移动到自身或其子树内时返回 cycle。 */
  it('拖进自己的子树里要拦住', () => {
    const style = styleOf(configOf())

    expect(twin2dPrimMoveBlock(style, 'a', { parentId: 'a2', index: 0 })).toBe(
      'cycle',
    )
    expect(twin2dPrimMoveBlock(style, 'a', { parentId: 'a', index: 0 })).toBe(
      'cycle',
    )
  })

  /** 验证移动不存在的图元时返回 missing。 */
  it('图元不在就说不在', () => {
    const style = styleOf(configOf())

    expect(
      twin2dPrimMoveBlock(style, '没有这个', { parentId: null, index: 0 }),
    ).toBe('missing')
  })

  /** 验证叶子图元允许移入容器盒内。 */
  it('叶子往盒里挪放行', () => {
    const style = styleOf(configOf())

    expect(twin2dPrimMoveBlock(style, 'b', { parentId: 'a2', index: 0 })).toBe(
      'none',
    )
  })

  /** 验证移动高子树时按子树整体高度校验深度上限。 */
  it('把一棵高子树往深处挪要按整棵树的高度拦', () => {
    const added = addPrim(
      configOf(),
      styleOf(configOf()),
      { parentId: null, index: 0 },
      tower(5),
      idSeq(),
    )
    const style = styleOf(added.config)

    expect(
      twin2dPrimMoveBlock(style, 'prim-1', { parentId: 'a2', index: 0 }),
    ).toBe('depth')
  })
})

/** 验证新增图元操作。 */
describe('新增图元', () => {
  /** 验证插入索引越界时追加至目标层末尾。 */
  it('下标越界就落到那一层的末尾', () => {
    const config = configOf()
    const added = addPrim(
      config,
      styleOf(config),
      { parentId: null, index: 99 },
      { kind: 'txt' },
      idSeq(),
    )

    expect(added.id).toBe('prim-1')
    expect(idsOf(primsOf(added.config))).toEqual([
      'a',
      'a1',
      'a2',
      'a2x',
      'b',
      'prim-1',
    ])
  })

  /** 验证新增图元可插入到容器盒的指定位置。 */
  it('落在一个盒里的指定位置', () => {
    const config = configOf()
    const added = addPrim(
      config,
      styleOf(config),
      { parentId: 'a', index: 0 },
      { kind: 'ico' },
      idSeq(),
    )

    expect(idsOf(primsOf(added.config))).toEqual([
      'a',
      'prim-1',
      'a1',
      'a2',
      'a2x',
      'b',
    ])
  })

  /** 验证落点非法时不修改配置并返回空 ID。 */
  it('落点收不下时一步都不动，也不交出指不到实处的 id', () => {
    const config = configOf()
    const tooDeep = addPrim(
      config,
      styleOf(config),
      { parentId: 'a2', index: 0 },
      tower(TWIN_2D_MAX_PRIM_DEPTH),
      idSeq(),
    )
    const notABox = addPrim(
      config,
      styleOf(config),
      { parentId: 'b', index: 0 },
      { kind: 'txt' },
      idSeq(),
    )

    expect(tooDeep.id).toBeNull()
    expect(tooDeep.config).toBe(config)
    expect(notABox.id).toBeNull()
    expect(notABox.config).toBe(config)
  })

  /** 验证缺失字段由归一化补全且结果归一化幂等。 */
  it('缺省交给归一化补，加完再归一化不变形', () => {
    const config = configOf()
    const added = addPrim(
      config,
      styleOf(config),
      { parentId: null, index: 0 },
      { kind: 'txt' },
      idSeq(),
    )
    const fresh = findTwin2dPrim(primsOf(added.config), 'prim-1')?.prim

    expect(fresh?.opacity).toBe(1)
    expect(fresh?.hidden).toBe(false)
    expect(normalizeTwin2dConfig(added.config)).toEqual(added.config)
  })
})

/** 验证复制图元及其子树操作。 */
describe('复制图元', () => {
  /** 验证副本插入原图元之后且子树中所有图元均获得新 ID。 */
  it('副本插在原件后面，子树里每一枚都重新发号', () => {
    const config = configOf()
    const copied = duplicatePrim(config, styleOf(config), 'a', idSeq())

    expect(copied.id).toBe('a-1')
    expect(idsOf(primsOf(copied.config))).toEqual([
      'a',
      'a1',
      'a2',
      'a2x',
      'a-1',
      'a1-2',
      'a2-3',
      'a2x-4',
      'b',
    ])
  })

  /** 验证复制后的整棵图元树无重复 ID 且归一化幂等。 */
  it('副本里一个 id 都不与原件重名', () => {
    const config = configOf()
    const copied = duplicatePrim(config, styleOf(config), 'a', idSeq())
    const all = idsOf(primsOf(copied.config))

    expect(new Set(all).size).toBe(all.length)
    expect(normalizeTwin2dConfig(copied.config)).toEqual(copied.config)
  })

  /** 验证复制叶子图元仅分配一个新 ID。 */
  it('复制一枚叶子只发一个号', () => {
    const config = configOf()
    const copied = duplicatePrim(config, styleOf(config), 'b', idSeq())

    expect(idsOf(primsOf(copied.config))).toEqual([
      'a',
      'a1',
      'a2',
      'a2x',
      'b',
      'b-1',
    ])
  })

  /** 验证复制不存在的图元时返回原配置引用与空 ID。 */
  it('图元不在就原样返回入参那份配置', () => {
    const config = configOf()
    const copied = duplicatePrim(config, styleOf(config), '没有这个', idSeq())

    expect(copied.id).toBeNull()
    expect(copied.config).toBe(config)
  })
})

/** 验证更新与删除图元操作。 */
describe('改与删', () => {
  /** 验证更新深层图元时保留无关分支引用。 */
  it('换掉深层的一枚，别的枝原样带回', () => {
    const config = configOf()
    const target = findTwin2dPrim(primsOf(config), 'a2x')?.prim
    const next =
      target === undefined
        ? config
        : updatePrim(config, styleOf(config), { ...target, opacity: 0.5 })

    expect(findTwin2dPrim(primsOf(next), 'a2x')?.prim.opacity).toBe(0.5)
    expect(findTwin2dPrim(primsOf(next), 'b')?.prim).toBe(
      findTwin2dPrim(primsOf(config), 'b')?.prim,
    )
  })

  /** 验证更新根层图元时保留同层其余图元引用。 */
  it('换掉根层的一枚，同层别的那些连引用都不换', () => {
    const config = configOf()
    const target = findTwin2dPrim(primsOf(config), 'b')?.prim
    const next =
      target === undefined
        ? config
        : updatePrim(config, styleOf(config), { ...target, opacity: 0.25 })

    expect(findTwin2dPrim(primsOf(next), 'b')?.prim.opacity).toBe(0.25)
    expect(primsOf(next).at(0)).toBe(primsOf(config).at(0))
  })

  /** 验证修改不存在的 ID 时返回原配置引用。 */
  it('换过 id 的那一枚只会被当成不在，配置原样返回', () => {
    const config = configOf()
    const target = findTwin2dPrim(primsOf(config), 'a1')?.prim
    const next =
      target === undefined
        ? config
        : updatePrim(config, styleOf(config), { ...target, id: '改过的' })

    expect(next).toBe(config)
  })

  /** 验证删除容器盒时同步移除其子树。 */
  it('删一枚盒把它的子树一起带走', () => {
    const config = configOf()
    const next = removePrim(config, styleOf(config), 'a2')

    expect(idsOf(primsOf(next))).toEqual(['a', 'a1', 'b'])
  })

  /** 验证删除不存在的图元时返回原配置引用。 */
  it('删不存在的原样返回入参那份配置', () => {
    const config = configOf()

    expect(removePrim(config, styleOf(config), '没有这个')).toBe(config)
  })

  /** 验证删除图元时不自动清理引用它的变体补丁。 */
  it('指着它的变体补丁不跟着删，交给诊断去报', () => {
    const config = configOf()
    const next = removePrim(config, styleOf(config), 'a1')

    expect(styleOf(next).variants.at(0)?.patch).toEqual({
      a1: { hidden: true },
    })
  })
})

/** 验证同级图元层序调整操作。 */
describe('同级层序', () => {
  /** 验证容器内图元上移仅与相邻兄弟交换顺序。 */
  it('盒里的一枚下移一层只与相邻的那个对调', () => {
    const config = configOf()
    const next = orderPrims(config, styleOf(config), 'a1', 'forward')

    expect(idsOf(primsOf(next))).toEqual(['a', 'a2', 'a2x', 'a1', 'b'])
  })

  /** 验证已在层序边界继续移动时返回原配置引用。 */
  it('已经到顶再上移就原样返回入参那份配置', () => {
    const config = configOf()

    expect(orderPrims(config, styleOf(config), 'a1', 'backward')).toBe(config)
    expect(orderPrims(config, styleOf(config), 'b', 'front')).toBe(config)
  })

  /** 验证目标图元不存在时返回原配置引用。 */
  it('图元不在就原样返回入参那份配置', () => {
    const config = configOf()

    expect(orderPrims(config, styleOf(config), '没有这个', 'front')).toBe(
      config,
    )
  })

  /** 验证置底将根层图元移至开头。 */
  it('置底把根层那一枚挪到表头', () => {
    const config = configOf()
    const next = orderPrims(config, styleOf(config), 'b', 'back')

    expect(idsOf(primsOf(next))).toEqual(['b', 'a', 'a1', 'a2', 'a2x'])
  })
})

/** 验证结构共享语义。 */
describe('别的枝原样带回', () => {
  /** 验证修改右侧分支时保留左侧兄弟盒引用。 */
  it('不含目标的兄弟盒连引用都不换', () => {
    const config = normalizeTwin2dConfig({
      styles: [
        {
          id: 'sty',
          prims: [
            { id: 'left', kind: 'box', children: [{ id: 'l1', kind: 'txt' }] },
            { id: 'right', kind: 'box', children: [{ id: 'r1', kind: 'txt' }] },
          ],
        },
      ],
    })
    const style = styleOf(config)
    const next = addPrim(
      config,
      style,
      { parentId: 'right', index: 0 },
      { kind: 'vec' },
      idSeq(),
    )

    expect(idsOf(primsOf(next.config))).toEqual([
      'left',
      'l1',
      'right',
      'prim-1',
      'r1',
    ])
    expect(primsOf(next.config).at(0)).toBe(style.prims.at(0))
  })
})

/** 验证跨级移动图元操作。 */
describe('跨级搬家', () => {
  /** 验证根层图元可移入深层容器盒。 */
  it('根层的一枚挪进深处的盒里', () => {
    const config = configOf()
    const next = movePrim(config, styleOf(config), 'b', {
      parentId: 'a2',
      index: 0,
    })

    expect(idsOf(primsOf(next))).toEqual(['a', 'a1', 'a2', 'b', 'a2x'])
  })

  /** 验证嵌套图元可移回根层。 */
  it('盒里的一枚挪回根层', () => {
    const config = configOf()
    const next = movePrim(config, styleOf(config), 'a2', {
      parentId: null,
      index: 0,
    })

    expect(idsOf(primsOf(next))).toEqual(['a2', 'a2x', 'a', 'a1', 'b'])
  })

  /** 验证同级后移按移动前的下标定位。 */
  it('同级往后拖时下标按动之前那张表数，不必自己减一', () => {
    const config = configOf()
    const next = movePrim(config, styleOf(config), 'a', {
      parentId: null,
      index: 2,
    })

    expect(idsOf(primsOf(next))).toEqual(['b', 'a', 'a1', 'a2', 'a2x'])
  })

  /** 验证非法或目标缺失的移动返回原配置引用。 */
  it('拦住的那几档一步都不动', () => {
    const config = configOf()
    const cycle = movePrim(config, styleOf(config), 'a', {
      parentId: 'a2x',
      index: 0,
    })
    const missing = movePrim(config, styleOf(config), '没有这个', {
      parentId: null,
      index: 0,
    })

    expect(cycle).toBe(config)
    expect(missing).toBe(config)
  })

  /** 验证移动到当前位置或紧邻其后时返回原配置引用。 */
  it('拖起来又放回原处就一步不动', () => {
    const config = configOf()
    const onto = movePrim(config, styleOf(config), 'a', {
      parentId: null,
      index: 0,
    })
    const after = movePrim(config, styleOf(config), 'a', {
      parentId: null,
      index: 1,
    })

    expect(onto).toBe(config)
    expect(after).toBe(config)
  })

  /** 验证跨级移动结果再次归一化保持幂等。 */
  it('搬完再归一化不变形', () => {
    const config = configOf()
    const next = movePrim(config, styleOf(config), 'b', {
      parentId: 'a',
      index: 1,
    })

    expect(normalizeTwin2dConfig(next)).toEqual(next)
  })
})

/** 验证节点级追加图元更新操作。 */
describe('节点级追加图元', () => {
  /** 验证更新单个追加图元时保留其余图元和节点引用且缺失 ID 无副作用。 */
  it('换掉一枚追加图元；同层别的那些与别的节点都不动', () => {
    const added = { config: withLayers() }
    const layer = layersOf(added.config).at(1)
    const next =
      layer === undefined
        ? added.config
        : updateNodeLayer(added.config, 'n1', { ...layer, opacity: 0.25 })
    const missing =
      layer === undefined
        ? added.config
        : updateNodeLayer(added.config, 'n1', { ...layer, id: '没有这个' })

    expect(layersOf(next).at(1)?.opacity).toBe(0.25)
    expect(layersOf(next).at(0)).toBe(layersOf(added.config).at(0))
    expect(next.nodes.at(1)).toBe(added.config.nodes.at(1))
    expect(missing).toBe(added.config)
  })
})
