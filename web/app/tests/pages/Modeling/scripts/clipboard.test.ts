/** @fileoverview 验证画布剪贴板载荷构建、深拷贝隔离、本地读写与异常结构容错。 */
import type { ModelingGraphEdge, ModelingGraphNode } from '@dt/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  clipOf,
  readClip,
  writeClip,
} from '@/pages/Modeling/Canvas/scripts/clipboard'

const KEY = 'dt.modeling.clipboard.v1' // 剪贴板本地存储键名

/**
 * 构造测试用流程图节点对象。
 * @param id 节点标识
 */
function node(id: string): ModelingGraphNode {
  return {
    id,
    operator: 'op',
    alias: '',
    config: { row_limit: 100 },
    position: { left: 10, top: 20 },
  }
}

/**
 * 构造测试用流程图连线对象。
 * @param from 起点节点标识
 * @param to 终点节点标识
 */
function edge(from: string, to: string): ModelingGraphEdge {
  return {
    id: `${from}->${to}`,
    from_node: from,
    from_port: 'out',
    to_node: to,
    to_port: 'in',
  }
}

beforeEach(() => {
  window.localStorage.clear()
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** 验证根据选中集合生成剪贴板载荷。 */
describe('由选中集造载荷', () => {
  /** 验证仅复制两端均被选中的内部连线。 */
  it('只搬两端都在选中集里的边', () => {
    const clip = clipOf(
      [node('a'), node('b'), node('c')],
      [edge('a', 'b'), edge('b', 'c')],
      ['a', 'b'],
    )

    expect(clip?.nodes.map((item) => item.id)).toEqual(['a', 'b'])
    expect(clip?.edges.map((item) => item.id)).toEqual(['a->b'])
  })

  /** 验证未选中任何节点时返回空值。 */
  it('什么都没选中时给 null', () => {
    expect(clipOf([node('a')], [], [])).toBeNull()
  })

  /** 验证生成的载荷与源节点配置相互隔离。 */
  it('载荷是深拷贝，之后改图改不到剪贴板里那份', () => {
    const source = node('a')
    const clip = clipOf([source], [], ['a'])
    source.config['row_limit'] = 999

    expect(clip?.nodes[0]?.config['row_limit']).toBe(100)
  })
})

/** 验证剪贴板持久化写入与反序列化校验。 */
describe('写进去再读回来', () => {
  /** 验证有效载荷可原样写回并读取。 */
  it('原样读得回来', () => {
    writeClip({ nodes: [node('a')], edges: [] })

    expect(readClip()?.nodes[0]?.id).toBe('a')
  })

  /** 验证未写入数据时读取返回空值。 */
  it('没写过时给 null', () => {
    expect(readClip()).toBeNull()
  })

  /** 验证存储内容为非法文本时返回空值且不抛错。 */
  it('存的不是 JSON 时给 null，不抛', () => {
    window.localStorage.setItem(KEY, '这不是 JSON')

    expect(readClip()).toBeNull()
  })

  /** 验证结构不完整的节点记录被丢弃。 */
  it('形状对不上的节点整条丢掉，不粘出半个节点来', () => {
    window.localStorage.setItem(
      KEY,
      JSON.stringify({ nodes: [{ id: 'a' }], edges: [] }),
    )

    expect(readClip()).toBeNull()
  })

  /** 验证节点位置缺失时默认补零坐标。 */
  it('位置缺失时补零，而不是变成 NaN 落到画布外', () => {
    window.localStorage.setItem(
      KEY,
      JSON.stringify({
        nodes: [{ id: 'a', operator: 'op' }],
        edges: [],
      }),
    )

    expect(readClip()?.nodes[0]?.position).toEqual({ left: 0, top: 0 })
  })

  /** 验证缺少端点的连线被过滤且保留有效节点。 */
  it('端点缺失的边丢掉，节点仍然粘得出来', () => {
    window.localStorage.setItem(
      KEY,
      JSON.stringify({
        nodes: [{ id: 'a', operator: 'op' }],
        edges: [{ id: 'x', from_node: 'a' }],
      }),
    )

    expect(readClip()?.edges).toEqual([])
  })

  /** 验证存储写入抛错时静默忽略异常。 */
  it('浏览器不给写时静默作罢，不把一次复制变成一条报错', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceeded')
    })

    expect(() => writeClip({ nodes: [node('a')], edges: [] })).not.toThrow()
  })

  /** 验证存储读取抛错时返回空值。 */
  it('浏览器不给读时给 null，不抛', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError')
    })

    expect(readClip()).toBeNull()
  })
})
