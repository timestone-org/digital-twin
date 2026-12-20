/**
 * @fileoverview 文件夹操作测试，验证文件夹增删改移不修改实体数组且支持跨夹移动与幂等移入。
 */
import { normalizeTwinConfig } from '@dt/twin-config'
import type { TwinConfig } from '@dt/twin-config'
import { describe, expect, it } from 'vitest'

import {
  NEW_FOLDER_NAME,
  addFolder,
  moveIntoFolder,
  removeFolder,
  removeFromFolder,
  renameFolder,
} from '@/pages/TwinEditor/scripts/folderOps'
import type { TwinEntityKind } from '@/pages/TwinEditor/scripts/types'

// 参与快照校验的实体集合类型列表
const ENTITY_KINDS: readonly TwinEntityKind[] = [
  'parts',
  'anchors',
  'cameras',
  'panels',
  'arrows',
  'flows',
]

/**
 * 构造包含多类实体与文件夹的测试配置。
 * @param over 需覆盖的配置字段
 */
function makeConfig(over: Record<string, unknown> = {}): TwinConfig {
  return normalizeTwinConfig({
    parts: [{ id: 'p1', name: '主机' }],
    anchors: [{ id: 'a1' }, { id: 'a2' }, { id: 'a3' }],
    cameras: [{ id: 'c1' }],
    panels: [{ id: 'pl1', anchorId: 'a1' }],
    arrows: [{ id: 'ar1' }],
    flows: [{ id: 'fl1', pathAnchors: ['a1', 'a2'] }],
    folders: [
      { id: 'f1', kind: 'anchors', name: '前段', itemIds: ['a1'] },
      { id: 'f2', kind: 'anchors', name: '后段', itemIds: [] },
      { id: 'fp', kind: 'parts', name: '整机', itemIds: ['p1'] },
    ],
    ...over,
  })
}

/**
 * 生成配置中各实体数组的序列化快照用于不变性校验。
 * @param config 待提取快照的孪生配置
 */
function entitySnapshot(config: TwinConfig): string {
  return JSON.stringify(ENTITY_KINDS.map((kind) => config[kind]))
}

/**
 * 创建按固定序列返回标识的测试工厂函数。
 * @param ids 预设的返回标识序列
 */
function idFactoryOf(...ids: string[]) {
  let cursor = 0
  return (prefix: string): string => {
    const id = ids[cursor] ?? `${prefix}-x${cursor}`
    cursor += 1
    return id
  }
}

/** 验证新建文件夹的追加位置、防重名与实体不变性。 */
describe('addFolder', () => {
  /** 验证新建空文件夹追加至列表末尾并返回其标识。 */
  it('追加一个空夹在夹表末尾，名字是「新文件夹」，返回夹 id', () => {
    const { config, id } = addFolder(
      makeConfig(),
      'anchors',
      idFactoryOf('fold-new'),
    )

    expect(id).toBe('fold-new')
    expect(config.folders.at(-1)).toEqual({
      id: 'fold-new',
      kind: 'anchors',
      name: NEW_FOLDER_NAME,
      itemIds: [],
    })
  })

  /** 验证生成标识冲突时自动更换未占用标识。 */
  it('id 工厂给出已用的 id 时避开它另铸一个', () => {
    const { config, id } = addFolder(makeConfig(), 'parts', () => 'f1')

    expect(id).not.toBe('f1')
    expect(id.startsWith('fold-')).toBe(true)
    expect(config.folders.filter((folder) => folder.id === 'f1')).toHaveLength(
      1,
    )
  })

  /** 验证新建文件夹不影响各实体数组。 */
  it('建夹不动实体数组', () => {
    const before = makeConfig()

    const { config } = addFolder(before, 'flows', idFactoryOf('fold-new'))

    expect(entitySnapshot(config)).toBe(entitySnapshot(before))
  })
})

/** 验证文件夹重命名与无变更原引用返回行为。 */
describe('renameFolder', () => {
  /** 验证重命名仅更新目标文件夹并去除首尾空白。 */
  it('改名落到那一个夹上，前后空白归一化剥掉', () => {
    const next = renameFolder(makeConfig(), 'f1', ' 进水段 ')

    expect(next.folders[0]?.name).toBe('进水段')
    expect(next.folders[1]?.name).toBe('后段')
  })

  /** 验证重命名不存在的文件夹时返回原配置引用。 */
  it('夹不存在时原引用返回', () => {
    const config = makeConfig()

    expect(renameFolder(config, 'ghost', '随便')).toBe(config)
  })

  /** 验证去除首尾空白后名称未变时返回原配置引用。 */
  it('trim 后名字没变时原引用返回', () => {
    const config = makeConfig()

    expect(renameFolder(config, 'f1', ' 前段 ')).toBe(config)
  })
})

/** 验证删除文件夹后的成员回退与实体不变性。 */
describe('removeFolder', () => {
  /** 验证删除文件夹仅移除文件夹对象且不改变实体数组。 */
  it('只删夹对象，成员回散行、实体数组逐字不动', () => {
    const before = makeConfig()

    const next = removeFolder(before, 'f1')

    expect(next.folders.map((folder) => folder.id)).toEqual(['f2', 'fp'])
    expect(entitySnapshot(next)).toBe(entitySnapshot(before))
  })

  /** 验证删除不存在的文件夹时返回原配置引用。 */
  it('夹不存在时原引用返回', () => {
    const config = makeConfig()

    expect(removeFolder(config, 'ghost')).toBe(config)
  })
})

/** 验证实体移入文件夹的跨夹移动、校验与幂等行为。 */
describe('moveIntoFolder', () => {
  /** 验证未归夹实体移入目标文件夹并追加在末尾。 */
  it('散行移入指定夹，追加在夹内末尾', () => {
    const next = moveIntoFolder(makeConfig(), 'f1', 'a2')

    expect(next.folders[0]?.itemIds).toEqual(['a1', 'a2'])
  })

  /** 验证实体可从靠前的文件夹移动至靠后的文件夹且不影响其他类型文件夹。 */
  it('从前面的夹挪到夹表后面的夹必须成功', () => {
    const next = moveIntoFolder(makeConfig(), 'f2', 'a1')

    expect(next.folders[0]?.itemIds).toEqual([])
    expect(next.folders[1]?.itemIds).toEqual(['a1'])
    expect(next.folders[2]?.itemIds).toEqual(['p1'])
  })

  /** 验证目标文件夹不存在时返回原配置引用。 */
  it('目标夹不存在时原引用返回', () => {
    const config = makeConfig()

    expect(moveIntoFolder(config, 'ghost', 'a1')).toBe(config)
  })

  /** 验证实体类型不匹配或实体不存在时返回原配置引用。 */
  it('实体不属于夹的 kind 时原引用返回', () => {
    const config = makeConfig()

    expect(moveIntoFolder(config, 'f1', 'p1')).toBe(config)
    expect(moveIntoFolder(config, 'f1', '不存在')).toBe(config)
  })

  /** 验证重复移入所在文件夹保持成员列表无重复。 */
  it('移回已在的夹是幂等的：成员表不重复', () => {
    const next = moveIntoFolder(makeConfig(), 'f1', 'a1')

    expect(next.folders[0]?.itemIds).toEqual(['a1'])
  })

  /** 验证移入文件夹不影响各实体数组。 */
  it('进夹不动七个实体数组', () => {
    const before = makeConfig()

    const next = moveIntoFolder(before, 'f2', 'a1')

    expect(entitySnapshot(next)).toBe(entitySnapshot(before))
  })
})

/** 验证实体移出文件夹的行为与实体不变性。 */
describe('removeFromFolder', () => {
  /** 验证实体从所在文件夹移除并恢复未归夹状态。 */
  it('从所在夹摘出，回到散行', () => {
    const next = removeFromFolder(makeConfig(), 'a1')

    expect(next.folders[0]?.itemIds).toEqual([])
  })

  /** 验证实体不在任何文件夹中时返回原配置引用。 */
  it('不在任何夹里时原引用返回', () => {
    const config = makeConfig()

    expect(removeFromFolder(config, 'a3')).toBe(config)
  })

  /** 验证移出文件夹不影响各实体数组。 */
  it('出夹不动七个实体数组', () => {
    const before = makeConfig()

    const next = removeFromFolder(before, 'a1')

    expect(entitySnapshot(next)).toBe(entitySnapshot(before))
  })
})
