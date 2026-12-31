/** @fileoverview 区块尺寸分配与本地份额存储的边界行为。 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  allocateSizes,
  initialShares,
  pairLimits,
  readShares,
  resizePair,
  writeShares,
} from '../../../src/components/DtResizableLayout/layoutSizes'

const panes = [
  { id: 'left', size: 1, minSize: 100 },
  { id: 'right', size: 3, minSize: 100 },
]
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.clear()
})

/** 验证区块尺寸分配、上限夹紧与默认权重回退逻辑。 */
describe('区块尺寸', () => {
  /** 验证极大有限份额不会导致尺寸溢出。 */
  it('极大有限份额不会使尺寸溢出为非有限数', () => {
    expect(allocateSizes([1e308, 1e308], panes, 1000).sizes).toEqual([500, 500])
  })
  /** 验证按份额比例分配并填满容器可用空间。 */
  it('按份额分配并填满可用空间', () => {
    const allocated = allocateSizes([1, 3], panes, 800).sizes
    expect(allocated[0]).toBeCloseTo(200)
    expect(allocated[1]).toBeCloseTo(600)
  })
  /** 验证低于下限的区块保留下限并由其余区块分摊余量。 */
  it('给低于下限的区域保留下限，其余区域分享余量', () => {
    expect(allocateSizes([1, 100], panes, 800).sizes).toEqual([100, 700])
    expect(
      allocateSizes([1, 2, 100], [...panes, { id: 'third', minSize: 300 }], 700)
        .sizes,
    ).toEqual([100, 100, 500])
  })
  /** 验证容器空间不足时按比例缩小下限而不溢出。 */
  it('容器不足时同比缩小下限，不产生溢出', () => {
    expect(allocateSizes([1, 3], panes, 100)).toEqual({
      sizes: [50, 50],
      minimums: [50, 50],
      maximums: [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY],
    })
    expect(allocateSizes([1, 3], panes, -10).sizes).toEqual([0, 0])
  })
  /** 验证区块最大尺寸约束在分配与调整时生效且容错非法上限。 */
  it('宽屏下遵守区块 maxSize 上限并把余量分给无上限区块', () => {
    const capped = [
      { id: 'sidebar', size: 0.2, minSize: 190, maxSize: 360 },
      { id: 'content', size: 0.8, minSize: 360 },
    ]
    const allocated = allocateSizes([0.2, 0.8], capped, 3840)
    expect(allocated.sizes).toEqual([360, 3480])
    expect(allocated.maximums).toEqual([360, Number.POSITIVE_INFINITY])

    const allCapped = [
      { id: 'a', size: 1, minSize: 100, maxSize: 200 },
      { id: 'b', size: 1, minSize: 100, maxSize: 200 },
    ]
    expect(allocateSizes([1, 1], allCapped, 1000).sizes).toEqual([500, 500])

    expect(
      resizePair(
        allocated.sizes,
        allocated.minimums,
        0,
        500,
        allocated.maximums,
      ),
    ).toEqual([360, 3480])
    expect(
      pairLimits(allocated.sizes, allocated.minimums, 0, allocated.maximums),
    ).toEqual({ min: 190, max: 360 })

    const rightCapped = [
      { id: 'doc', size: 7, minSize: 300, maxSize: -1 },
      { id: 'cfg', size: 3, minSize: 200, maxSize: 400 },
    ]
    const allocRight = allocateSizes([7, 3], rightCapped, 2000)
    expect(allocRight.sizes).toEqual([1600, 400])
    expect(
      pairLimits(allocRight.sizes, allocRight.minimums, 0, allocRight.maximums),
    ).toEqual({ min: 1600, max: 1800 })
  })
  /** 验证缺失或非法份额与最小尺寸回退至安全默认值。 */
  it('缺省或非有限份额与最小尺寸回退安全值', () => {
    expect(
      initialShares([
        { id: 'one' },
        { id: 'two', size: Number.NaN },
        { id: 'three', size: -1 },
      ]),
    ).toEqual([1, 1, 1])
    expect(
      allocateSizes(
        [Number.NaN, -1],
        [{ id: 'one' }, { id: 'two', minSize: -5 }],
        500,
      ).sizes,
    ).toEqual([250, 250])
    expect(allocateSizes([], [], 500).sizes).toEqual([])
  })
  /** 验证调整分隔条时仅变更相邻两块尺寸并夹紧到下限。 */
  it('只调整相邻两个区域并夹紧到两侧下限', () => {
    expect(resizePair([200, 300, 400], [100, 150, 200], 0, 350)).toEqual([
      350, 150, 400,
    ])
    expect(resizePair([200, 300, 400], [100, 150, 200], 1, -100)).toEqual([
      200, 150, 550,
    ])
    expect(pairLimits([], [], 0)).toEqual({ min: 0, max: 0 })
  })
  /** 验证传入份额数量不足时其余区块采用默认权重。 */
  it('份额数量少于区块数量时使用缺省权重', () => {
    expect(allocateSizes([], panes, 600).sizes).toEqual([300, 300])
  })
  /** 验证越界分隔位置或非有限目标尺寸保持原数组不变。 */
  it('无效分隔位置和非有限尺寸不改变原尺寸', () => {
    for (const [index, wanted] of [
      [-1, 20],
      [2, 20],
      [0, Number.NaN],
    ]) {
      expect(resizePair([100, 200], [50, 50], index ?? 0, wanted ?? 0)).toEqual(
        [100, 200],
      )
    }
  })
})

/** 验证布局份额持久化读写与异常兜底行为。 */
describe('尺寸份额存档', () => {
  /** 验证按稳定区块 id 读写份额不受区块重排影响。 */
  it('依稳定区块 id 读写份额，布局重排不串尺寸', () => {
    writeShares(panes, [400, 600], 'layout')
    expect(readShares([...panes].reverse(), 'layout')).toEqual([600, 400])
  })
  /** 验证存档内容损坏或包含非法字段时回退到初始份额。 */
  it('未知或非法存档字段按各区域初始份额回退', () => {
    localStorage.setItem('layout', '{"left":0,"right":"bad","extra":5}')
    expect(readShares(panes, 'layout')).toEqual([1, 3])
    for (const raw of ['null', '[]', '5', '{']) {
      localStorage.setItem('layout', raw)
      expect(readShares(panes, 'layout')).toEqual([1, 3])
    }
  })
  /** 验证未指定 storageKey 时跳过存储访问。 */
  it('未提供存储键不会读写存储', () => {
    const get = vi.spyOn(Storage.prototype, 'getItem')
    const set = vi.spyOn(Storage.prototype, 'setItem')
    expect(readShares(panes, undefined)).toEqual([1, 3])
    writeShares(panes, [1, 3], undefined)
    expect(get).not.toHaveBeenCalled()
    expect(set).not.toHaveBeenCalled()
  })
  /** 验证本地存储访问抛错时不影响正常返回与执行。 */
  it('存储拒绝访问不影响尺寸调整', () => {
    const getItem = vi.fn(() => {
      throw new Error('blocked')
    })
    const setItem = vi.fn(() => {
      throw new Error('blocked')
    })
    vi.stubGlobal('localStorage', { getItem, setItem })
    expect(readShares(panes, 'layout')).toEqual([1, 3])
    expect(() => writeShares(panes, [1, 3], 'layout')).not.toThrow()
    expect(getItem).toHaveBeenCalledWith('layout')
    expect(setItem).toHaveBeenCalledOnce()
  })
  /** 验证写入份额时过滤掉非有限数值。 */
  it('持久化时过滤不可用的份额', () => {
    writeShares(panes, [Number.NaN], 'layout')
    expect(readShares(panes, 'layout')).toEqual([1, 1])
  })
})
