/** @fileoverview 大纲文件夹归一化、成员过滤、去重与幂等性测试。 */
import { describe, expect, it } from 'vitest'

import { normalizeTwinConfig } from '../src/normalize'
import { normalizeFolders } from '../src/normalizeFolders'
import type { TwinFolderHosts } from '../src/normalizeFolders'

/**
 * 构造仅含指定实体标识列表的文件夹宿主集合。
 * @param over 按实体类别覆盖的标识列表
 */
function hosts(over: Partial<TwinFolderHosts> = {}): TwinFolderHosts {
  return {
    parts: [],
    anchors: [],
    cameras: [],
    panels: [],
    arrows: [],
    flows: [],
    ...over,
  }
}

const ANCHOR_HOSTS = hosts({ anchors: [{ id: 'a1' }, { id: 'a2' }] }) // 测试用锚点宿主集合

/** 验证单个文件夹对象的合法性过滤与标识生成。 */
describe('单夹的形状', () => {
  /** 验证非对象夹条目会被丢弃。 */
  it('非 record 的夹整条丢弃', () => {
    expect(normalizeFolders([null, 'x', 42, []], ANCHOR_HOSTS)).toEqual([])
  })

  /** 验证非法类别的文件夹会被丢弃。 */
  it('kind 不在闭合集合里时丢整夹', () => {
    expect(
      normalizeFolders(
        [{ id: 'f1', kind: 'ghosts', itemIds: ['a1'] }],
        ANCHOR_HOSTS,
      ),
    ).toEqual([])
  })

  /** 验证缺失标识按原始下标生成且结果幂等。 */
  it('id 缺失按原始下标铸 fold-<index>，再跑一遍不再变', () => {
    const raw = [null, { kind: 'anchors', itemIds: ['a1'] }]
    const once = normalizeFolders(raw, ANCHOR_HOSTS)

    expect(once[0]?.id).toBe('fold-1')
    expect(normalizeFolders(once, ANCHOR_HOSTS)).toEqual(once)
  })

  /** 验证生成标识避让已存在的显式标识。 */
  it('铸 id 避让显式 id：显式 fold-1 在场时缺 id 夹铸成 fold-2', () => {
    const folders = normalizeFolders(
      [
        { id: 'fold-1', kind: 'anchors', itemIds: [] },
        { kind: 'anchors', itemIds: ['a1'] },
      ],
      ANCHOR_HOSTS,
    )

    expect(folders.map((folder) => folder.id)).toEqual(['fold-1', 'fold-2'])
    expect(folders[0]?.itemIds).toEqual([])
    expect(folders[1]?.itemIds).toEqual(['a1'])
  })

  /** 验证生成标识同时避让已生成与显式标识。 */
  it('铸 id 也避让先铸出的 id，顺延到头一个空位', () => {
    const folders = normalizeFolders(
      [
        { kind: 'anchors', itemIds: [] },
        { kind: 'anchors', itemIds: [] },
        { id: 'fold-1', kind: 'anchors', itemIds: [] },
      ],
      ANCHOR_HOSTS,
    )

    expect(folders.map((folder) => folder.id)).toEqual([
      'fold-0',
      'fold-2',
      'fold-1',
    ])
  })

  /** 验证文件夹名称去除首尾空白并将非字符串归一为空串。 */
  it('名字去空白，非字符串归空串', () => {
    const folders = normalizeFolders(
      [
        { id: 'f1', kind: 'anchors', name: ' 温度组 ', itemIds: [] },
        { id: 'f2', kind: 'anchors', name: 42, itemIds: [] },
      ],
      ANCHOR_HOSTS,
    )

    expect(folders.map((folder) => folder.name)).toEqual(['温度组', ''])
  })

  /** 验证空文件夹保留并归一化为空成员数组。 */
  it('空夹合法，成员表归成空数组', () => {
    expect(
      normalizeFolders([{ id: 'f1', kind: 'anchors' }], ANCHOR_HOSTS),
    ).toEqual([{ id: 'f1', kind: 'anchors', name: '', itemIds: [] }])
  })
})

/** 验证文件夹成员过滤与去重规则。 */
describe('成员表', () => {
  /** 验证剔除不存在的成员标识并保留有效成员。 */
  it('悬空的 itemId 剔掉，实体表里有的留着', () => {
    const folders = normalizeFolders(
      [{ id: 'f1', kind: 'anchors', itemIds: ['a1', 'ghost', 'a2'] }],
      ANCHOR_HOSTS,
    )

    expect(folders[0]?.itemIds).toEqual(['a1', 'a2'])
  })

  /** 验证悬空成员仅在夹所属类别内判定。 */
  it('悬空按夹自己的 kind 判：别的类里有同名 id 也不算', () => {
    const mixed = hosts({ parts: [{ id: 'x' }] })

    expect(
      normalizeFolders([{ id: 'f1', kind: 'anchors', itemIds: ['x'] }], mixed),
    ).toEqual([{ id: 'f1', kind: 'anchors', name: '', itemIds: [] }])
  })

  /** 验证同一夹内重复成员只保留首个。 */
  it('夹内自重复只留一份', () => {
    const folders = normalizeFolders(
      [{ id: 'f1', kind: 'anchors', itemIds: ['a1', 'a1', ' a1 '] }],
      ANCHOR_HOSTS,
    )

    expect(folders[0]?.itemIds).toEqual(['a1'])
  })

  /** 验证同类别跨夹重复成员归属先出现的文件夹。 */
  it('同 kind 跨夹重复取先见者，后面的夹里剔掉', () => {
    const folders = normalizeFolders(
      [
        { id: 'f1', kind: 'anchors', itemIds: ['a1'] },
        { id: 'f2', kind: 'anchors', itemIds: ['a1', 'a2'] },
      ],
      ANCHOR_HOSTS,
    )

    expect(folders[0]?.itemIds).toEqual(['a1'])
    expect(folders[1]?.itemIds).toEqual(['a2'])
  })

  /** 验证不同类别的文件夹跨夹去重互不干扰。 */
  it('不同 kind 的夹互不抢成员：跨夹去重只在同类内做', () => {
    const mixed = hosts({
      anchors: [{ id: 'same' }],
      parts: [{ id: 'same' }],
    })
    const folders = normalizeFolders(
      [
        { id: 'f1', kind: 'anchors', itemIds: ['same'] },
        { id: 'f2', kind: 'parts', itemIds: ['same'] },
      ],
      mixed,
    )

    expect(folders[0]?.itemIds).toEqual(['same'])
    expect(folders[1]?.itemIds).toEqual(['same'])
  })
})

/** 验证文件夹整表缺失、非数组与幂等归一化行为。 */
describe('整表', () => {
  /** 验证缺少文件夹字段时归一为空数组。 */
  it('旧配置没有 folders 时归成空表', () => {
    expect(normalizeFolders(undefined, ANCHOR_HOSTS)).toEqual([])
    expect(normalizeTwinConfig({}).folders).toEqual([])
  })

  /** 验证非数组输入按空文件夹列表处理。 */
  it('非数组的 folders 当没配', () => {
    expect(normalizeFolders('nope', ANCHOR_HOSTS)).toEqual([])
  })

  /** 验证引用自动生成实体标识的成员被视为有效成员。 */
  it('成员指向铸造 id 的实体时不算悬空', () => {
    const config = normalizeTwinConfig({
      anchors: [{ name: '没给 id' }],
      folders: [{ id: 'f1', kind: 'anchors', itemIds: ['anchor-0'] }],
    })

    expect(config.folders[0]?.itemIds).toEqual(['anchor-0'])
  })

  /** 验证避让冲突生成的标识重复归一化保持稳定。 */
  it('走了避让路径铸出的 id 再归一一遍逐字段相等', () => {
    const once = normalizeTwinConfig({
      anchors: [{ id: 'a1' }],
      folders: [
        { id: 'fold-1', kind: 'anchors', itemIds: [] },
        { kind: 'anchors', itemIds: ['a1'] },
      ],
    })

    expect(once.folders.map((folder) => folder.id)).toEqual([
      'fold-1',
      'fold-2',
    ])
    expect(normalizeTwinConfig(once)).toEqual(once)
  })

  /** 验证重复归一化后文件夹列表逐字段相等。 */
  it('归一化两遍逐字段相等：悬空、跨夹重复与铸 id 都收敛', () => {
    const raw = {
      anchors: [{ id: 'a1' }, { name: '铸 id' }],
      folders: [
        { kind: 'anchors', itemIds: ['a1', 'ghost'] },
        { id: 'f2', kind: 'anchors', itemIds: ['a1', 'anchor-1'] },
        { kind: 'nope', itemIds: ['a1'] },
      ],
    }
    const once = normalizeTwinConfig(raw)

    expect(normalizeTwinConfig(once)).toEqual(once)
    expect(once.folders).toEqual([
      { id: 'fold-0', kind: 'anchors', name: '', itemIds: ['a1'] },
      { id: 'f2', kind: 'anchors', name: '', itemIds: ['anchor-1'] },
    ])
  })
})
