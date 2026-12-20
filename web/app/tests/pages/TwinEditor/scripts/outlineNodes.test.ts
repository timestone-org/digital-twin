/**
 * @fileoverview 大纲树构建、删除影响与诊断映射测试，验证分组顺序、行属性、文件夹视图及问题跳转目标。
 */
import { collectTwinConfigIssues, normalizeTwinConfig } from '@dt/twin-config'
import type { TwinConfig } from '@dt/twin-config'
import { describe, expect, it } from 'vitest'

import {
  TWIN_SCENE_ENTRIES,
  buildTwinOutline,
  twinFlaggedIds,
  twinIssueSelection,
  twinRemoveImpact,
  twinRemoveImpactText,
} from '@/pages/TwinEditor/scripts/outlineNodes'

/**
 * 构造包含各实体类型的测试配置。
 * @param over 需覆盖的配置字段
 */
function makeConfig(over: Record<string, unknown> = {}): TwinConfig {
  return normalizeTwinConfig({
    parts: [{ id: 'p1', name: '主机', nodes: ['n1', 'n2'] }],
    anchors: [
      { id: 'a1', name: '进水温度', unit: '℃' },
      { id: 'a2', name: '' },
    ],
    cameras: [{ id: 'c1', name: '全景', isDefault: true }],
    viewpoints: { items: ['c1'] },
    panels: [
      {
        id: 'pl1',
        name: '牌一',
        anchorId: 'a1',
        fields: [{ key: 'f1' }, { key: 'f2' }],
      },
    ],
    arrows: [{ id: 'ar1', name: '流向' }],
    flows: [{ id: 'fl1', name: '蒸汽', pathAnchors: ['a1', 'a2'] }],
    ...over,
  })
}

/**
 * 从构建结果中获取指定分组。
 * @param config 孪生配置
 * @param key 目标分组键名
 */
function sectionOf(config: TwinConfig, key: string) {
  const found = buildTwinOutline(config, new Set()).find(
    (section) => section.key === key,
  )
  if (found === undefined) throw new Error(`缺少分组 ${key}`)
  return found
}

/** 验证大纲分组顺序与场景区入口定义。 */
describe('分组', () => {
  /** 验证实体分组按固定顺序排列且不含单例场景项。 */
  it('实体分组按固定顺序摊开，单例都在「场景」区不进分组', () => {
    const keys = buildTwinOutline(makeConfig(), new Set()).map((s) => s.key)

    expect(keys).toEqual([
      'parts',
      'anchors',
      'cameras',
      'panels',
      'arrows',
      'flows',
    ])
  })

  /** 验证场景区入口包含对应的选中状态标识。 */
  it('「场景」区三行各带自己的选中值', () => {
    expect(TWIN_SCENE_ENTRIES.map((entry) => entry.selection)).toEqual([
      { kind: 'model' },
      { kind: 'viewpoints' },
      { kind: 'roam' },
    ])
  })

  /** 验证实体分组携带集合类型与中文标题。 */
  it('实体段带集合名与中文标题', () => {
    const anchors = sectionOf(makeConfig(), 'anchors')

    expect(anchors.kind).toBe('anchors')
    expect(anchors.title).toBe('锚点')
  })
})

/** 验证大纲行的序号、标题、显隐、可移性、唯一键与附加信息。 */
describe('行', () => {
  /** 验证行序号按文档顺序从 1 开始编号。 */
  it('序号从 1 起，就是文档序', () => {
    const rows = sectionOf(makeConfig(), 'anchors').rows

    expect(rows.map((row) => row.index)).toEqual([1, 2])
    expect(rows.map((row) => row.id)).toEqual(['a1', 'a2'])
  })

  /** 验证名称为空时行标题回退显示实体标识。 */
  it('名字空着的行退回显示 id', () => {
    const rows = sectionOf(makeConfig(), 'anchors').rows

    expect(rows[0]?.label).toBe('进水温度')
    expect(rows[1]?.label).toBe('a2')
  })

  /** 验证视点行不返回显隐状态值。 */
  it('视点没有显隐字段，它的行不给显隐值', () => {
    expect(sectionOf(makeConfig(), 'cameras').rows[0]?.visible).toBeNull()
  })

  /** 验证除视点外的五类实体行均包含显隐状态值。 */
  it('其余五类都带显隐值', () => {
    const kinds = ['parts', 'anchors', 'panels', 'arrows', 'flows']
    const config = makeConfig()

    for (const kind of kinds) {
      expect(sectionOf(config, kind).rows[0]?.visible).toBe(true)
    }
  })

  /** 验证隐藏实体的行显隐状态反映配置值。 */
  it('隐藏了的实体，行上的显隐值跟着变', () => {
    const config = makeConfig({
      parts: [{ id: 'p1', name: '主机', visibility: { visible: false } }],
    })

    expect(sectionOf(config, 'parts').rows[0]?.visible).toBe(false)
  })

  /** 验证首尾行的上移与下移可用状态。 */
  it('头一行不能上移、末一行不能下移', () => {
    const rows = sectionOf(makeConfig(), 'anchors').rows

    expect(rows[0]?.canMoveUp).toBe(false)
    expect(rows[0]?.canMoveDown).toBe(true)
    expect(rows[1]?.canMoveUp).toBe(true)
    expect(rows[1]?.canMoveDown).toBe(false)
  })

  /** 验证仅有一行时不可上移也不可下移。 */
  it('只剩一行时上下都动不了', () => {
    expect(sectionOf(makeConfig(), 'parts').rows[0]?.canMoveDown).toBe(false)
  })

  /** 验证重复标识的不同行仍具有唯一的行键。 */
  it('id 重复时两行的 key 仍然互不相同', () => {
    const config = makeConfig({
      anchors: [
        { id: 'same', name: '甲' },
        { id: 'same', name: '乙' },
      ],
    })
    const rows = sectionOf(config, 'anchors').rows

    expect(rows[0]?.key).not.toBe(rows[1]?.key)
  })

  /** 验证被诊断命中的实体行带有告警标记。 */
  it('诊断点到的实体，行上打红点', () => {
    const rows = buildTwinOutline(makeConfig(), new Set(['a2'])).find(
      (section) => section.key === 'anchors',
    )?.rows

    expect(rows?.[0]?.flagged).toBe(false)
    expect(rows?.[1]?.flagged).toBe(true)
  })

  /** 验证各类型实体行生成各自的附加元信息。 */
  it('名字后面的补充信息各类各算各的', () => {
    const config = makeConfig()

    expect(sectionOf(config, 'parts').rows[0]?.meta).toBe('2 节点')
    expect(sectionOf(config, 'panels').rows[0]?.meta).toBe('2 字段')
    expect(sectionOf(config, 'flows').rows[0]?.meta).toBe('2 锚点')
    expect(sectionOf(config, 'cameras').rows[0]?.meta).toBe('默认')
    expect(sectionOf(config, 'anchors').rows[0]?.meta).toBe('℃')
  })

  /** 验证部件行附加信息体现父子归属关系。 */
  it('部件行写出它在装配里的位置', () => {
    const config = makeConfig({
      parts: [
        { id: 'unit', name: '机组', nodes: ['n1'] },
        { id: 'air', name: '主机', parentId: 'unit', nodes: [] },
        { id: 'rotor', name: '转子', parentId: 'air', nodes: [] },
      ],
    })
    const rows = sectionOf(config, 'parts').rows

    expect(rows[0]?.meta).toBe('1 节点 · 收 1 件')
    expect(rows[1]?.meta).toBe('0 节点 · 属于 机组 · 收 1 件')
    expect(rows[2]?.meta).toBe('0 节点 · 属于 主机')
  })

  /** 验证配置父级部件后仍按文档顺序编号。 */
  it('挂了上级也不改行序号，仍是文档序', () => {
    const config = makeConfig({
      parts: [
        { id: 'air', name: '主机', parentId: 'unit' },
        { id: 'unit', name: '机组' },
      ],
    })
    const rows = sectionOf(config, 'parts').rows

    expect(rows.map((row) => [row.id, row.index])).toEqual([
      ['air', 1],
      ['unit', 2],
    ])
  })

  /** 验证非默认视点行的附加信息为空字符串。 */
  it('非默认视点的 meta 是空串，不写「默认」', () => {
    const config = makeConfig({ cameras: [{ id: 'c1', name: '侧视' }] })

    expect(sectionOf(config, 'cameras').rows[0]?.meta).toBe('')
  })

  /** 验证未命名信息牌按关联锚点或字段生成可读标题并在附加信息保留标识。 */
  it('未命名信息牌按关联锚点或首字段自动生成可读标题，id 降格放进 meta', () => {
    const config = makeConfig({
      anchors: [{ id: 'a1', name: '进水温度' }],
      panels: [
        {
          id: 'panel-a1b2',
          name: '',
          anchorId: 'a1',
          fields: [{ key: 't', label: '温度' }],
        },
        {
          id: 'panel-c3d4',
          name: '',
          anchorId: '',
          fields: [
            { key: 't', label: '供温' },
            { key: 'p', label: '压差' },
          ],
        },
        { id: 'panel-raw', name: '', anchorId: '', fields: [] },
      ],
    })
    const rows = sectionOf(config, 'panels').rows

    expect(rows[0]).toMatchObject({
      label: '信息牌 · 进水温度',
      meta: '1 字段 · panel-a1b2',
    })
    expect(rows[1]).toMatchObject({
      label: '信息牌 · 供温/压差',
      meta: '2 字段 · panel-c3d4',
    })
    expect(rows[2]).toMatchObject({ label: 'panel-raw', meta: '0 字段' })
  })
})

/** 验证文件夹视图的排序、成员归属、计数与重复标识处理。 */
describe('夹视图', () => {
  const FOLDERED = {
    anchors: [
      { id: 'a1', name: '进水温度' },
      { id: 'a2', name: '回水温度' },
      { id: 'a3', name: '流量' },
    ],
    folders: [
      { id: 'f2', kind: 'anchors', name: '后段', itemIds: ['a3'] },
      { id: 'f1', kind: 'anchors', name: '', itemIds: ['a1'] },
      { id: 'fp', kind: 'parts', name: '整机', itemIds: ['p1'] },
    ],
  }

  /** 验证各分组仅列出自身类型的文件夹并保持夹表顺序。 */
  it('夹按夹表序排，只列自己段的夹', () => {
    const anchors = sectionOf(makeConfig(FOLDERED), 'anchors')

    expect(anchors.folders.map((folder) => folder.id)).toEqual(['f2', 'f1'])
  })

  /** 验证文件夹折叠键包含前缀且空名称回退为文件夹标识。 */
  it('夹的折叠键带 folder: 前缀，名字空着退回夹 id', () => {
    const anchors = sectionOf(makeConfig(FOLDERED), 'anchors')

    expect(anchors.folders[0]?.key).toBe('folder:f2')
    expect(anchors.folders[0]?.label).toBe('后段')
    expect(anchors.folders[1]?.label).toBe('f1')
  })

  /** 验证已入夹成员不再出现在未归夹行列表中。 */
  it('成员进了夹就不再是散行，散行按文档序排在后', () => {
    const anchors = sectionOf(makeConfig(FOLDERED), 'anchors')

    expect(anchors.rows.map((row) => row.id)).toEqual(['a2'])
  })

  /** 验证夹内行序号仍保持文档顺序。 */
  it('夹内行的序号仍是文档序，不按夹内位置重排', () => {
    const anchors = sectionOf(makeConfig(FOLDERED), 'anchors')

    expect(anchors.folders[0]?.rows.map((row) => row.index)).toEqual([3])
    expect(anchors.folders[1]?.rows.map((row) => row.index)).toEqual([1])
    expect(anchors.rows.map((row) => row.index)).toEqual([2])
  })

  /** 验证夹内多个成员按文档顺序排列。 */
  it('夹内成员多于一个时按文档序排，不按成员表序', () => {
    const config = makeConfig({
      anchors: [{ id: 'a1' }, { id: 'a2' }, { id: 'a3' }],
      folders: [{ id: 'f1', kind: 'anchors', itemIds: ['a3', 'a1'] }],
    })
    const anchors = sectionOf(config, 'anchors')

    expect(anchors.folders[0]?.rows.map((row) => row.id)).toEqual(['a1', 'a3'])
  })

  /** 验证分组计数等于夹内行与未归夹行之和。 */
  it('段计数是夹内加散行的总数', () => {
    expect(sectionOf(makeConfig(FOLDERED), 'anchors').count).toBe(3)
  })

  /** 验证空文件夹保留且成员列表为空。 */
  it('空夹留在夹表里，成员是空表', () => {
    const config = makeConfig({
      folders: [{ id: 'f-empty', kind: 'anchors', itemIds: [] }],
    })

    expect(sectionOf(config, 'anchors').folders[0]?.rows).toEqual([])
  })

  /** 验证重复标识的多行同时归入引用该标识的文件夹。 */
  it('重复 id 的两行进成员表指到的同一个夹', () => {
    const config = makeConfig({
      anchors: [
        { id: 'same', name: '甲' },
        { id: 'same', name: '乙' },
      ],
      folders: [{ id: 'f1', kind: 'anchors', itemIds: ['same'] }],
    })
    const anchors = sectionOf(config, 'anchors')

    expect(anchors.folders[0]?.rows.map((row) => row.label)).toEqual([
      '甲',
      '乙',
    ])
    expect(anchors.rows).toEqual([])
  })
})

/** 验证删除实体时的引用影响统计与提示文案。 */
describe('删除的连带影响', () => {
  /** 验证删除锚点统计关联信息牌与能量流数量。 */
  it('删锚点数出引用它的信息牌与能量流', () => {
    expect(twinRemoveImpact(makeConfig(), 'anchors', 'a1')).toMatchObject({
      panels: 1,
      flows: 1,
      viewpoints: 0,
    })
  })

  /** 验证删除视点统计视点切换中的引用数量。 */
  it('删视点数出视点切换里引用它的项', () => {
    expect(twinRemoveImpact(makeConfig(), 'cameras', 'c1')).toMatchObject({
      panels: 0,
      flows: 0,
      viewpoints: 1,
    })
  })

  /** 验证删除部件不统计其他实体引用影响。 */
  it('删部件不牵连别人', () => {
    expect(twinRemoveImpact(makeConfig(), 'parts', 'p1')).toEqual({
      panels: 0,
      flows: 0,
      viewpoints: 0,
      parts: 0,
    })
  })

  /** 验证删除视点统计部件远距取景引用数量。 */
  it('删视点数出远距取景指着它的部件', () => {
    const config = makeConfig({
      parts: [{ id: 'p1', click: { far: 'view', cameraId: 'c9' } }],
      cameras: [{ id: 'c9' }],
    })

    expect(twinRemoveImpact(config, 'cameras', 'c9')).toMatchObject({
      parts: 1,
    })
  })

  /** 验证删除视点提示文案包含受影响的部件远距取景数量。 */
  it('删视点的确认文案点名那几个部件', () => {
    const config = makeConfig({
      parts: [{ id: 'p1', click: { far: 'view', cameraId: 'c9' } }],
      cameras: [{ id: 'c9' }],
    })
    const text = twinRemoveImpactText(config, 'cameras', 'c9')

    expect(text).toContain('1 个部件的远距取景')
  })

  /** 验证无人引用的锚点删除提示文案为空。 */
  it('没人引用的锚点删了也不牵连别人', () => {
    expect(twinRemoveImpactText(makeConfig(), 'anchors', 'a9')).toBe('')
  })

  /** 验证删除锚点提示文案列出受影响的信息牌与能量流数量。 */
  it('确认文案点名会悬空的张数与条数', () => {
    const text = twinRemoveImpactText(makeConfig(), 'anchors', 'a1')

    expect(text).toContain('1 张信息牌')
    expect(text).toContain('1 条能量流')
  })

  /** 验证删除视点提示文案包含受影响的视点切换项数。 */
  it('删视点的确认文案点名视点切换里的项数', () => {
    expect(twinRemoveImpactText(makeConfig(), 'cameras', 'c1')).toContain(
      '视点切换里的 1 项',
    )
  })
})

/** 验证诊断问题到目标实体或配置段的映射规则。 */
describe('诊断到实体的映射', () => {
  const broken = makeConfig({
    anchors: [
      { id: 'a1', name: '甲' },
      { id: 'a1', name: '乙' },
    ],
    viewpoints: { items: ['ghost'] },
    panels: [{ id: 'pl1', anchorId: 'missing', fields: [{ key: 'f1' }] }],
    flows: [{ id: 'fl1', pathAnchors: ['a1'] }],
  })
  const issues = collectTwinConfigIssues(broken)

  /**
   * 按诊断类型查找测试配置产生的诊断条目。
   * @param kind 诊断问题类型
   */
  function issueOf(kind: string) {
    const found = issues.find((issue) => issue.kind === kind)
    if (found === undefined) throw new Error(`缺少 ${kind} 这条诊断`)
    return found
  }

  /** 验证测试配置包含四类预期诊断问题。 */
  it('四类问题都被收出来了', () => {
    expect(issues.map((issue) => issue.kind).sort()).toEqual([
      'dangling-anchor',
      'dangling-camera',
      'duplicate-id',
      'flow-too-short',
    ])
  })

  /** 验证重复标识诊断映射到对应类型的实体。 */
  it('重复 id 跳到那一类的实体', () => {
    expect(twinIssueSelection(issueOf('duplicate-id'))).toEqual({
      kind: 'anchors',
      id: 'a1',
    })
  })

  /** 验证悬空视点诊断映射到视点切换段。 */
  it('悬空视点跳到视点切换段，不跳那个不存在的视点', () => {
    expect(twinIssueSelection(issueOf('dangling-camera'))).toEqual({
      kind: 'viewpoints',
    })
  })

  /** 验证悬空锚点诊断映射到引用该锚点的信息牌。 */
  it('悬空锚点跳到指过去的那张牌', () => {
    expect(twinIssueSelection(issueOf('dangling-anchor'))).toEqual({
      kind: 'panels',
      id: 'pl1',
    })
  })

  /** 验证节点不足的能量流诊断映射到该能量流实体。 */
  it('画不出的流跳到那条流', () => {
    expect(twinIssueSelection(issueOf('flow-too-short'))).toEqual({
      kind: 'flows',
      id: 'fl1',
    })
  })

  /** 验证无法解析到实体的路径返回 null。 */
  it('落不到实体上的路径不给跳', () => {
    expect(
      twinIssueSelection({
        kind: 'duplicate-id',
        entityId: 'x',
        path: 'unknown.field',
        detail: '',
      }),
    ).toBeNull()
  })

  /** 验证模型段诊断映射到模型配置段。 */
  it('模型段的问题跳到模型检查器', () => {
    expect(
      twinIssueSelection({
        kind: 'model-effect-missing-id',
        entityId: 'model',
        path: 'model.effect.effectId',
        detail: '',
      }),
    ).toEqual({ kind: 'model' })
  })

  /** 验证漫游段诊断映射到漫游配置段。 */
  it('漫游的问题跳到漫游段', () => {
    expect(
      twinIssueSelection({
        kind: 'roam-too-short',
        entityId: '',
        path: 'roamTour.items',
        detail: '',
      }),
    ).toEqual({ kind: 'roam' })
  })

  /** 验证非字母开头的诊断路径返回 null。 */
  it('不以字母开头的路径不给跳', () => {
    expect(
      twinIssueSelection({
        kind: 'duplicate-id',
        entityId: 'x',
        path: '0.bad',
        detail: '',
      }),
    ).toBeNull()
  })

  /** 验证告警标识集合包含诊断关联的实体标识。 */
  it('红点集合收的是诊断点到的实体 id', () => {
    expect(twinFlaggedIds(issues)).toContain('pl1')
  })
})
