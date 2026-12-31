/**
 * @fileoverview 大纲搜索过滤测试，验证关键词匹配、文本切片、整段与整夹放行及场景区过滤行为。
 */
import { normalizeTwinConfig } from '@dt/twin-config'
import { describe, expect, it } from 'vitest'

import {
  filterTwinOutline,
  matchSlices,
} from '@/pages/TwinEditor/scripts/outlineFilter'
import {
  TWIN_SCENE_ENTRIES,
  buildTwinOutline,
} from '@/pages/TwinEditor/scripts/outlineNodes'
import type { TwinOutlineSection } from '@/pages/TwinEditor/scripts/outlineNodes'

/** 构造测试用大纲分组数据。 */
function sections(): TwinOutlineSection[] {
  return buildTwinOutline(
    normalizeTwinConfig({
      parts: [{ id: 'p1', name: '主机' }],
      anchors: [
        { id: 'a1', name: '进水温度' },
        { id: 'a2', name: '回水温度' },
        { id: 'AX-9', name: '流量' },
      ],
      folders: [
        { id: 'f1', kind: 'anchors', name: '温度组', itemIds: ['a1', 'a2'] },
        { id: 'f2', kind: 'anchors', name: '备用组', itemIds: [] },
      ],
    }),
    new Set(),
  )
}

/**
 * 按给定关键词过滤测试大纲数据。
 * @param query 搜索关键词
 */
function filtered(query: string) {
  return filterTwinOutline(sections(), TWIN_SCENE_ENTRIES, query)
}

/**
 * 从过滤后的大纲视图中查找指定分组。
 * @param view 过滤后的大纲视图
 * @param key 目标分组键名
 */
function sectionOf(view: ReturnType<typeof filtered>, key: string) {
  const found = view.sections.find((item) => item.section.key === key)
  if (found === undefined) throw new Error(`过滤后没有 ${key} 这一段`)
  return found
}

/** 验证 matchSlices 的大小写无关匹配与切片规则。 */
describe('matchSlices', () => {
  /** 验证空关键词返回 null。 */
  it('空词不算命中', () => {
    expect(matchSlices('进水温度', '')).toBeNull()
  })

  /** 验证未匹配时返回 null。 */
  it('没命中返回 null', () => {
    expect(matchSlices('进水温度', '压力')).toBeNull()
  })

  /** 验证命中时返回可拼回原文的三段切片。 */
  it('命中给三段切片，拼回去就是原文', () => {
    const slices = matchSlices('进水温度', '水温')

    expect(slices).toEqual({ before: '进', match: '水温', after: '度' })
  })

  /** 验证匹配忽略大小写且切片保留原文大小写。 */
  it('不分大小写，切片保留原文的大小写', () => {
    expect(matchSlices('TempOut', 'tempo')).toEqual({
      before: '',
      match: 'TempO',
      after: 'ut',
    })
  })

  /** 验证全文匹配时前后切片为空字符串。 */
  it('命中在开头与结尾时空段是空串', () => {
    expect(matchSlices('温度', '温度')).toEqual({
      before: '',
      match: '温度',
      after: '',
    })
  })
})

/** 验证空搜索词下的直通视图行为。 */
describe('空词直通', () => {
  /** 验证空词时过滤未激活且保留全部分组、文件夹、行与场景项。 */
  it('active 为 false，段、夹、散行与场景区全都在', () => {
    const view = filtered('')

    expect(view.active).toBe(false)
    expect(view.scene).toHaveLength(3)
    expect(view.sections).toHaveLength(6)
    expect(sectionOf(view, 'anchors').folders).toHaveLength(2)
    expect(sectionOf(view, 'anchors').rows).toHaveLength(1)
  })

  /** 验证纯空白搜索词按空词处理。 */
  it('全空白的词等于空词', () => {
    expect(filtered('   ').active).toBe(false)
  })

  /** 验证直通态下不产生任何高亮切片。 */
  it('直通态没有任何高亮切片', () => {
    const anchors = sectionOf(filtered(''), 'anchors')

    expect(anchors.slices).toBeNull()
    expect(anchors.folders.every((folder) => folder.slices === null)).toBe(true)
  })

  /** 验证直通态的命中计数等于分组内条目总数。 */
  it('直通态的 hitCount 是段内总数', () => {
    expect(sectionOf(filtered(''), 'anchors').hitCount).toBe(3)
  })
})

/** 验证按行名称与行标识匹配时的过滤规则。 */
describe('按行匹配', () => {
  /** 验证匹配前会去除搜索词首尾空白。 */
  it('词先 trim 再匹配', () => {
    const view = filtered('  回水  ')

    expect(view.active).toBe(true)
    const anchors = sectionOf(view, 'anchors')
    expect(anchors.folders).toHaveLength(1)
    expect(anchors.folders[0]?.rows.map((item) => item.row.id)).toEqual(['a2'])
  })

  /** 验证行名命中时返回切片并仅保留命中行。 */
  it('行名命中带切片，夹里只剩命中的行', () => {
    const anchors = sectionOf(filtered('回水'), 'anchors')

    expect(anchors.folders[0]?.rows[0]?.slices).toEqual({
      before: '',
      match: '回水',
      after: '温度',
    })
    expect(anchors.hitCount).toBe(1)
  })

  /** 验证按行标识命中时保留该行但不生成名称高亮切片。 */
  it('按行 id 命中时行放行但名字不高亮', () => {
    const anchors = sectionOf(filtered('ax-9'), 'anchors')

    expect(anchors.rows.map((item) => item.row.id)).toEqual(['AX-9'])
    expect(anchors.rows[0]?.slices).toBeNull()
  })

  /** 验证无命中内容的分组会被过滤掉。 */
  it('没命中的段整个隐藏', () => {
    const view = filtered('主机')

    expect(view.sections.map((item) => item.section.key)).toEqual(['parts'])
  })

  /** 验证无任何匹配时分组与场景区均为空。 */
  it('谁都不命中时段与场景都空', () => {
    const view = filtered('压缩机')

    expect(view.sections).toEqual([])
    expect(view.scene).toEqual([])
  })
})

/** 验证分组标题与文件夹名称命中时的整块放行规则。 */
describe('整段与整夹放行', () => {
  /** 验证分组标题命中时保留整段内容与计数。 */
  it('段标题命中显示整段：夹、散行一个不少', () => {
    const anchors = sectionOf(filtered('锚点'), 'anchors')

    expect(anchors.slices).not.toBeNull()
    expect(anchors.folders).toHaveLength(2)
    expect(anchors.rows).toHaveLength(1)
    expect(anchors.hitCount).toBe(3)
  })

  /** 验证文件夹名称命中时保留整夹内容并返回标题切片。 */
  it('夹名命中显示整夹，夹名带切片', () => {
    const anchors = sectionOf(filtered('温度组'), 'anchors')

    expect(anchors.folders).toHaveLength(1)
    expect(anchors.folders[0]?.slices).toEqual({
      before: '',
      match: '温度组',
      after: '',
    })
    expect(anchors.folders[0]?.rows.map((item) => item.row.id)).toEqual([
      'a1',
      'a2',
    ])
  })

  /** 验证夹名未命中且夹内无命中行时隐藏该文件夹。 */
  it('夹名没命中且夹内无命中时整夹隐藏', () => {
    const anchors = sectionOf(filtered('回水'), 'anchors')

    expect(anchors.folders.map((item) => item.folder.id)).toEqual(['f1'])
  })
})

/** 验证场景区条目的搜索匹配行为。 */
describe('场景区', () => {
  /** 验证场景区按标题匹配并返回对应切片。 */
  it('场景行按标题命中，命中的带切片', () => {
    const view = filtered('漫游')

    expect(view.scene.map((item) => item.entry.key)).toEqual(['roam'])
    expect(view.scene[0]?.slices).toEqual({
      before: '自动',
      match: '漫游',
      after: '',
    })
  })
})
