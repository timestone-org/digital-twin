/**
 * @fileoverview 六类实体增删改移测试，验证不可变返回、防重名、复制重排与字段更新归一化行为。
 */
import { normalizeTwinConfig } from '@dt/twin-config'
import { describe, expect, it } from 'vitest'

import {
  addEntity,
  duplicateEntity,
  moveEntity,
  newEntityId,
  removeEntity,
  updateEntity,
} from '@/pages/TwinEditor/scripts/entityOps'

/** 生成按调用顺序递增的测试标识工厂函数。 */
function sequence(): (prefix: string) => string {
  let index = 0
  return (prefix) => {
    index += 1
    return `${prefix}-${index}`
  }
}

const EMPTY = normalizeTwinConfig({}) // 空孪生配置测试夹具

/** 验证实体新增行为。 */
describe('新增', () => {
  /** 验证新实体追加至末尾并返回生成标识。 */
  it('追加在末尾，并回新实体的 id', () => {
    const first = addEntity(EMPTY, 'anchors', sequence())

    expect(first.id).toBe('anchor-1')
    expect(first.config.anchors).toHaveLength(1)
    expect(first.config.anchors[0]?.id).toBe('anchor-1')
  })

  /** 验证新增实体名称按序号递增。 */
  it('名字按序号排，空名字在大纲树上没法认', () => {
    const one = addEntity(EMPTY, 'anchors', sequence())
    const two = addEntity(one.config, 'anchors', sequence())

    expect(two.config.anchors[1]?.name).toBe('锚点 2')
  })

  /** 验证新增信息牌默认包含一个字段及默认小数位。 */
  it('新信息牌自带一个字段，不是一张空卡片', () => {
    const added = addEntity(EMPTY, 'panels', sequence())

    expect(added.config.panels[0]?.fields).toHaveLength(1)
    expect(added.config.panels[0]?.fields[0]?.decimals).toBe(2)
  })

  /** 验证标识冲突时自动更换新标识以避免重名。 */
  it('id 撞了会另换一个，不产生重名', () => {
    const taken = normalizeTwinConfig({ anchors: [{ id: 'anchor-1' }] })
    const added = addEntity(taken, 'anchors', () => 'anchor-1')

    expect(added.id).not.toBe('anchor-1')
    expect(new Set(added.config.anchors.map((item) => item.id)).size).toBe(2)
  })

  /** 验证默认生成的标识携带实体前缀。 */
  it('缺省 id 带前缀，一眼看得出是什么', () => {
    expect(newEntityId('anchor')).toMatch(/^anchor-[0-9a-f]{6}$/)
  })

  /** 验证新增操作不修改原配置对象。 */
  it('原来那份配置一个字都没被改', () => {
    addEntity(EMPTY, 'anchors', sequence())

    expect(EMPTY.anchors).toHaveLength(0)
  })
})

/** 验证实体删除行为。 */
describe('删除', () => {
  /** 验证仅移除指定标识的实体。 */
  it('只删点名的那个', () => {
    const config = normalizeTwinConfig({
      anchors: [{ id: 'a1' }, { id: 'a2' }],
    })

    const next = removeEntity(config, 'anchors', 'a1')

    expect(next.anchors.map((item) => item.id)).toEqual(['a2'])
  })

  /** 验证删除实体时不自动清理其他实体对它的引用。 */
  it('不顺手清理指向它的引用', () => {
    const config = normalizeTwinConfig({
      anchors: [{ id: 'a1' }],
      panels: [{ id: 'p1', anchorId: 'a1' }],
    })

    const next = removeEntity(config, 'anchors', 'a1')

    expect(next.panels[0]?.anchorId).toBe('a1')
  })

  /** 验证删除不存在的标识时不报错且保留原集合。 */
  it('删一个不存在的 id 不出错也不改动', () => {
    const config = normalizeTwinConfig({ anchors: [{ id: 'a1' }] })

    expect(removeEntity(config, 'anchors', 'nope').anchors).toHaveLength(1)
  })
})

/** 验证实体复制行为。 */
describe('复制', () => {
  /** 验证复制实体插入原项之后并赋予新标识与副本名称。 */
  it('插在原件后面，换新 id 并改名', () => {
    const config = normalizeTwinConfig({
      anchors: [{ id: 'a1', name: '进口' }, { id: 'a2' }],
    })

    const next = duplicateEntity(config, 'anchors', 'a1', sequence())

    expect(next.config.anchors.map((item) => item.id)).toEqual([
      'a1',
      'anchor-1',
      'a2',
    ])
    expect(next.config.anchors[1]?.name).toBe('进口 副本')
  })

  /** 验证复制不存在的标识时返回空标识与原配置引用。 */
  it('复制不存在的 id 时原样返回', () => {
    const config = normalizeTwinConfig({ anchors: [{ id: 'a1' }] })

    const next = duplicateEntity(config, 'anchors', 'nope', sequence())

    expect(next.id).toBeNull()
    expect(next.config).toBe(config)
  })
})

/** 验证实体重排行为。 */
describe('重排', () => {
  const config = normalizeTwinConfig({
    anchors: [{ id: 'a1' }, { id: 'a2' }, { id: 'a3' }],
  })

  /** 验证实体上移和下移各移动一个位置。 */
  it('上移与下移各挪一格', () => {
    expect(
      moveEntity(config, 'anchors', 'a2', -1).anchors.map((item) => item.id),
    ).toEqual(['a2', 'a1', 'a3'])
    expect(
      moveEntity(config, 'anchors', 'a2', 1).anchors.map((item) => item.id),
    ).toEqual(['a1', 'a3', 'a2'])
  })

  /** 验证边界位置继续上移或下移时返回原配置引用。 */
  it('顶到头再上移、到底再下移都原样返回', () => {
    expect(moveEntity(config, 'anchors', 'a1', -1)).toBe(config)
    expect(moveEntity(config, 'anchors', 'a3', 1)).toBe(config)
  })
})

/** 验证实体字段更新行为。 */
describe('改字段', () => {
  /** 验证更新操作仅修改目标实体而不影响其余实体。 */
  it('只改点名的那个，其余原样', () => {
    const config = normalizeTwinConfig({
      anchors: [
        { id: 'a1', name: '旧' },
        { id: 'a2', name: '别动' },
      ],
    })

    const next = updateEntity(config, 'anchors', 'a1', { name: '新' })

    expect(next.anchors[0]?.name).toBe('新')
    expect(next.anchors[1]?.name).toBe('别动')
  })

  /** 验证更新不存在的标识时返回原配置引用。 */
  it('改不存在的 id 原样返回', () => {
    const config = normalizeTwinConfig({ anchors: [{ id: 'a1' }] })

    expect(updateEntity(config, 'anchors', 'nope', { name: 'x' })).toBe(config)
  })

  /** 验证更新后结果仍保留完整的归一化默认字段。 */
  it('写完仍是一份归一化的配置，缺省字段都在', () => {
    const config = normalizeTwinConfig({ anchors: [{ id: 'a1' }] })

    const next = updateEntity(config, 'anchors', 'a1', { name: '进口' })

    expect(next.anchors[0]?.visibility.visible).toBe(true)
    expect(next.anchors[0]?.decimals).toBeNull()
  })
})
