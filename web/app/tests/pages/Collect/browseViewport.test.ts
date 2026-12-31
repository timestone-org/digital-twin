/** @fileoverview 地址空间虚拟行顺序、分页入口与窗口边界。 */
import { describe, expect, it } from 'vitest'
import type { TreeNode } from '@/pages/Collect/scripts/browseTree'
import { toNodes } from '@/pages/Collect/scripts/browseTree'
import {
  browseWindow,
  visibleBrowseRows,
} from '@/pages/Collect/scripts/browseViewport'

/**
 * 构造单个测试树节点夹具。
 * @param address 节点寻址串
 */
function node(address: string): TreeNode {
  const result = toNodes([
    {
      address,
      name: address,
      has_children: false,
      is_variable: true,
      data_type: 'float',
    },
  ])[0]
  if (result === undefined) throw new Error('节点夹具为空')
  return result
}

/** 可见展开行顺序与唯一键测试。 */
describe('展开行', () => {
  /** 验证空树与根分页入口行输出。 */
  it('空树没有节点，根分页入口单独成行', () => {
    expect(visibleBrowseRows([], null, false)).toEqual([])
    expect(visibleBrowseRows([], 'next', true)).toEqual([
      {
        kind: 'more',
        key: 'more:[]',
        address: null,
        name: '根节点',
        isLoading: true,
        depth: 0,
      },
    ])
  })

  /** 验证展开节点、错误提示和分页入口按层级顺序排列。 */
  it('按层级顺序列出展开节点、错误和子层分页入口', () => {
    const root = node('root')
    root.isVariable = false
    root.hasChildren = true
    root.isOpen = true
    root.error = '读取失败'
    root.nextToken = 'next'
    root.children = [node('child')]
    const rows = visibleBrowseRows([root, node('sibling')], 'root-next', false)

    expect(rows.map((row) => [row.kind, row.depth, row.key])).toEqual([
      ['node', 0, 'node:["root"]'],
      ['error', 1, 'error:["root"]'],
      ['node', 1, 'node:["root","child"]'],
      ['more', 1, 'more:["root"]'],
      ['node', 0, 'node:["sibling"]'],
      ['more', 0, 'more:[]'],
    ])
  })

  /** 验证收起节点不包含缓存的子树与分页入口。 */
  it('收起节点不索引缓存的子树与继续浏览入口', () => {
    const root = node('root')
    root.children = [node('child')]
    root.nextToken = 'next'
    expect(
      visibleBrowseRows([root], null, false).map((row) => row.key),
    ).toEqual(['node:["root"]'])
  })

  /** 验证无游标的截断子树仍输出继续浏览入口。 */
  it('截断子树没有游标也保留继续浏览入口', () => {
    const root = node('root')
    root.isOpen = true
    root.isIncomplete = true
    expect(
      visibleBrowseRows([root], null, false).map((row) => row.kind),
    ).toEqual(['node', 'more'])
  })

  /** 验证多父路径引用同一节点时各路径行键保持唯一。 */
  it('多父引用共享节点时每条路径的节点、错误与续页键都唯一', () => {
    const roots = ['A', 'B'].map((address) => {
      const root = node(address)
      root.isOpen = true
      const shared = node('X')
      shared.isOpen = true
      shared.error = '读取失败'
      shared.nextToken = 'next'
      shared.children = [node('variable')]
      root.children = [shared]
      return root
    })
    const rows = visibleBrowseRows(roots, null, false)
    expect(new Set(rows.map((row) => row.key)).size).toBe(rows.length)
    const sharedRows = rows.filter(
      (row) => row.kind === 'node' && row.node.address === 'X',
    )
    expect(sharedRows.map((row) => row.key)).toEqual([
      'node:["A","X"]',
      'node:["B","X"]',
    ])
  })

  /** 验证地址特殊字符不会导致不同祖先路径行键冲突。 */
  it('地址中的分隔符和引号不与另一条祖先路径碰撞', () => {
    const left = node('A/B')
    left.isOpen = true
    left.children = [node('C"')]
    const right = node('A')
    right.isOpen = true
    right.children = [node('B/C"')]
    const rows = visibleBrowseRows([left, right], null, false)
    expect(new Set(rows.map((row) => row.key)).size).toBe(4)
  })
})

/** 虚拟窗口起止索引边界测试。 */
describe('虚拟窗口边界', () => {
  /** 验证不同总数、滚动偏移和视口高度下的窗口范围。 */
  it.each([
    [0, 0, 480, 0, 0],
    [1, 0, 480, 0, 1],
    [10000, 0, 480, 0, 21],
    [10000, 32000, 480, 994, 1021],
    [10000, 99999999, 480, 9979, 10000],
    [5, 99999999, 480, 0, 5],
    [100, -100, 96, 0, 9],
  ])('总数 %i 滚动 %i 高度 %i', (total, top, height, start, end) => {
    expect(browseWindow(total, top, height)).toEqual({ start, end })
  })
})
