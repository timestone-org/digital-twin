/** @fileoverview 地址空间树的节点查找、变量索引、编码建议、勾选态与子树合并单元测试。 */
import { describe, expect, it } from 'vitest'
import type { CollectBrowseItem, CollectSubtreeItem } from '@dt/contracts'

import type { TreeNode } from '@/pages/Collect/scripts/browseTree'
import {
  findNode,
  graftSubtree,
  selectionStates,
  suggestCode,
  toNodes,
  unloadedUnder,
  variableIndex,
  variablesUnder,
} from '@/pages/Collect/scripts/browseTree'

/**
 * 构造采集浏览节点夹具。
 * @param address 节点寻址串
 * @param overrides 需要覆盖的节点字段
 */
function browsed(
  address: string,
  overrides: Partial<CollectBrowseItem> = {},
): CollectBrowseItem {
  return {
    address,
    name: address,
    has_children: false,
    is_variable: true,
    data_type: null,
    ...overrides,
  }
}

/** 展开与查找相关测试。 */
describe('展开与查找', () => {
  /** 验证新转换节点默认未展开。 */
  it('刚转出来的节点还没展开过', () => {
    const nodes = toNodes([browsed('ns=2;s=A', { has_children: true })])
    expect(nodes[0]?.children).toBeNull()
  })

  /** 验证可递归查找到深层节点。 */
  it('深层节点也找得到', () => {
    const nodes = toNodes([browsed('ns=2;s=A', { has_children: true })])
    const root = nodes[0]
    if (root) root.children = toNodes([browsed('ns=2;s=A.B')])

    expect(findNode(nodes, 'ns=2;s=A.B')?.address).toBe('ns=2;s=A.B')
  })

  /** 验证查找不存在节点时返回空值而不抛错。 */
  it('找不到就是 null，不抛', () => {
    expect(findNode(toNodes([browsed('ns=2;s=A')]), '不存在')).toBeNull()
  })
})

/** 变量索引构建测试。 */
describe('变量索引', () => {
  /** 验证索引仅收录变量节点。 */
  it('只收变量节点——对象节点建成点位就是永远读不到值', () => {
    const nodes = toNodes([
      browsed('ns=2;s=Obj', { is_variable: false, has_children: true }),
      browsed('ns=2;s=Var'),
    ])
    expect([...variableIndex(nodes).keys()]).toEqual(['ns=2;s=Var'])
  })

  /** 验证索引包含已展开子层的变量节点。 */
  it('展开过的子层也一起收', () => {
    const nodes = toNodes([
      browsed('ns=2;s=Obj', { is_variable: false, has_children: true }),
    ])
    const root = nodes[0]
    if (root) root.children = toNodes([browsed('ns=2;s=Obj.Var')])

    expect([...variableIndex(nodes).keys()]).toEqual(['ns=2;s=Obj.Var'])
  })
})

/** 寻址串推荐编码测试。 */
describe('从寻址串猜编码', () => {
  /** 验证取末段路径并转为小写编码。 */
  it('取最后一段并转成下划线小写', () => {
    expect(suggestCode('ns=2;s=Plant1.Line1.OutletTemp')).toBe('outlettemp')
  })

  /** 验证非字母数字分隔符会合并为单个下划线。 */
  it('中间的非字母数字并成一个下划线', () => {
    expect(suggestCode('ns=2;s=A.Outlet-Temp 1')).toBe('outlet_temp_1')
  })

  /** 验证数字标识可生成对应编码。 */
  it('数字标识也认', () => {
    expect(suggestCode('ns=2;i=1024')).toBe('1024')
  })

  /** 验证无转写函数时中文名称返回空串。 */
  it('没有转写函数时中文名猜不出，返回空串交给人填', () => {
    expect(suggestCode('ns=2;s=出口温度')).toBe('')
  })

  /** 验证提供转写函数时按转写结果生成编码。 */
  it('给了转写函数就按它推，中文名也有个能看懂的编码', () => {
    expect(suggestCode('ns=2;s=测试.出口温度', () => 'chu_kou_wen_du')).toBe(
      'chu_kou_wen_du',
    )
  })

  /** 验证中英混排名称整段参与转写。 */
  it('⚠ 中英混排整段转写：只把中文当分隔符扔掉会只剩一个 1', () => {
    /**
     * 将测试中文混排文本转写为拼音编码。
     * @param text 待转写文本
     */
    const romanize = (text: string) => (text === '温度1' ? 'wen_du_1' : '')
    expect(suggestCode('ns=2;s=A.温度1', romanize)).toBe('wen_du_1')
  })

  /** 验证转写失败时仍返回空串。 */
  it('转写不出来（字典没加载上）时仍然留空，不退回那个 1', () => {
    expect(suggestCode('ns=2;s=A.温度1')).toBe('')
  })
})

/** 子树变量收集与未加载层级识别测试。 */
describe('子树里的变量与待补拉的层', () => {
  /** 构造含变量与未加载子对象的测试子树。 */
  function subtree(): TreeNode {
    const [root] = toNodes([
      browsed('ns=2;s=Line1', { is_variable: false, has_children: true }),
    ])
    if (root === undefined) throw new Error('夹具坏了')
    root.children = toNodes([
      browsed('ns=2;s=Line1.Temp'),
      browsed('ns=2;s=Line1.Zone', { is_variable: false, has_children: true }),
    ])
    return root
  }

  /** 验证收集子树已加载变量并跳过对象节点。 */
  it('收得到已加载的变量，跳过对象节点', () => {
    expect(variablesUnder(subtree()).map((one) => one.address)).toEqual([
      'ns=2;s=Line1.Temp',
    ])
  })

  /** 验证未加载子层的对象节点会被列出。 */
  it('没拉过子层的对象节点会被列出来——它们就是「全选」要补拉的', () => {
    expect(unloadedUnder(subtree()).map((one) => one.address)).toEqual([
      'ns=2;s=Line1.Zone',
    ])
  })

  /** 验证所有子层加载完毕后不再有待补拉节点。 */
  it('全部拉过之后没有待补拉的', () => {
    const root = subtree()
    const zone = findNode([root], 'ns=2;s=Line1.Zone')
    if (zone !== null) zone.children = []
    expect(unloadedUnder(root)).toEqual([])
  })
})

/** 节点勾选态计算测试。 */
describe('勾选态', () => {
  /** 构造已加载两个变量的测试树。 */
  function loaded(): TreeNode[] {
    const nodes = toNodes([
      browsed('ns=2;s=Line1', { is_variable: false, has_children: true }),
    ])
    const root = nodes[0]
    if (root === undefined) throw new Error('夹具坏了')
    root.children = toNodes([
      browsed('ns=2;s=Line1.Temp'),
      browsed('ns=2;s=Line1.Flow'),
    ])
    return nodes
  }

  /** 验证未勾选任何子节点时父节点为 none。 */
  it('一个都没勾是 none', () => {
    const states = selectionStates(loaded(), new Set())
    expect(states.get('ns=2;s=Line1')).toBe('none')
  })

  /** 验证部分勾选时父节点为 some。 */
  it('勾了一部分是 some', () => {
    const states = selectionStates(loaded(), new Set(['ns=2;s=Line1.Temp']))
    expect(states.get('ns=2;s=Line1')).toBe('some')
  })

  /** 验证全部勾选且无未加载层级时父节点为 all。 */
  it('全勾且已拉全是 all', () => {
    const states = selectionStates(
      loaded(),
      new Set(['ns=2;s=Line1.Temp', 'ns=2;s=Line1.Flow']),
    )
    expect(states.get('ns=2;s=Line1')).toBe('all')
  })

  /** 验证存在未加载子层时父节点最多为 some。 */
  it('⚠ 下面还有没拉过的层时最多只能是 some', () => {
    const nodes = loaded()
    const root = nodes[0]
    root?.children?.push(
      ...toNodes([
        browsed('ns=2;s=Line1.Zone', {
          is_variable: false,
          has_children: true,
        }),
      ]),
    )
    const states = selectionStates(
      nodes,
      new Set(['ns=2;s=Line1.Temp', 'ns=2;s=Line1.Flow']),
    )
    expect(states.get('ns=2;s=Line1')).toBe('some')
  })

  /** 验证已导入点位不影响父节点全选态计算。 */
  it('⚠ 已建过点位的变量不算「该勾而没勾」，否则上层永远停在半选', () => {
    const states = selectionStates(
      loaded(),
      new Set(['ns=2;s=Line1.Temp']),
      new Set(['ns=2;s=Line1.Flow']),
    )
    expect(states.get('ns=2;s=Line1')).toBe('all')
  })

  /** 验证变量节点自身勾选态按是否选中返回。 */
  it('变量自己的态就是勾没勾', () => {
    const states = selectionStates(loaded(), new Set(['ns=2;s=Line1.Temp']))
    expect(states.get('ns=2;s=Line1.Temp')).toBe('all')
    expect(states.get('ns=2;s=Line1.Flow')).toBe('none')
  })
})

/** 子树遍历结果合并测试。 */
describe('把一次子树遍历接回树上', () => {
  /**
   * 构造带父引用的子树遍历项夹具。
   * @param parent 父节点寻址串
   * @param address 当前节点寻址串
   * @param overrides 需要覆盖的节点字段
   */
  function walked(
    parent: string | null,
    address: string,
    overrides: Partial<CollectSubtreeItem> = {},
  ): CollectSubtreeItem {
    return { ...browsed(address, overrides), parent }
  }

  /** 构造用于挂载遍历结果的根节点夹具。 */
  function root(): TreeNode {
    const node = toNodes([
      browsed('ns=2;s=L1', { has_children: true, is_variable: false }),
    ])[0]
    if (node === undefined) throw new Error('夹具不对')
    return node
  }

  /** 验证扁平遍历结果按父子关系还原层级。 */
  it('平铺的结果按 parent 拼回层级', () => {
    const node = root()

    graftSubtree(
      node,
      [
        walked('ns=2;s=L1', 'ns=2;s=L1.Dev', {
          has_children: true,
          is_variable: false,
        }),
        walked('ns=2;s=L1.Dev', 'ns=2;s=L1.Dev.T'),
      ],
      true,
    )

    expect(node.children?.[0]?.address).toBe('ns=2;s=L1.Dev')
    expect(node.children?.[0]?.children?.[0]?.address).toBe('ns=2;s=L1.Dev.T')
    expect(unloadedUnder(node)).toEqual([])
  })

  /** 验证合并时复用已有节点并保留展开状态。 */
  it('⚠ 已经在树上的节点原样留用，展开着的层不会被收起来', () => {
    const node = root()
    node.children = toNodes([
      browsed('ns=2;s=L1.Dev', { has_children: true, is_variable: false }),
    ])
    const kept = node.children[0]
    if (kept === undefined) throw new Error('夹具不对')
    kept.isOpen = true

    graftSubtree(
      node,
      [
        walked('ns=2;s=L1', 'ns=2;s=L1.Dev', {
          has_children: true,
          is_variable: false,
        }),
        walked('ns=2;s=L1.Dev', 'ns=2;s=L1.Dev.T'),
      ],
      true,
    )

    expect(node.children[0]).toBe(kept)
    expect(kept.isOpen).toBe(true)
  })

  /** 验证完整遍历结果为空时将节点标记为无子层。 */
  it('⚠ 整棵走全了，没子层就是真没有——就地纠正掉那个骗人的箭头', () => {
    const node = root()

    graftSubtree(node, [], true)

    expect(node.hasChildren).toBe(false)
    expect(node.children).toEqual([])
  })

  /** 验证未完整遍历为空时保留待加载状态。 */
  it('⚠ 没走全时不敢下这个结论，留着「还没拉过」', () => {
    const node = root()

    graftSubtree(node, [], false)

    expect(node.hasChildren).toBe(true)
    expect(node.children).toBeNull()
  })

  /** 验证未完整遍历的分支仍计入待补拉并使父节点保持半选。 */
  it('⚠ 没走全的那一枝留在「还没拉过」，上层因此只能算半选', () => {
    const node = root()

    graftSubtree(
      node,
      [
        walked('ns=2;s=L1', 'ns=2;s=L1.Dev', {
          has_children: true,
          is_variable: false,
        }),
        walked('ns=2;s=L1', 'ns=2;s=L1.T'),
      ],
      false,
    )

    expect(unloadedUnder(node).map((one) => one.address)).toEqual([
      'ns=2;s=L1',
      'ns=2;s=L1.Dev',
    ])
    const states = selectionStates([node], new Set(['ns=2;s=L1.T']))
    expect(states.get('ns=2;s=L1')).toBe('some')
  })
})
