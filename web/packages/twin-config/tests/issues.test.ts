/** @fileoverview 孪生配置问题收集（重复标识、悬空引用、无效几何与区间）测试。 */
import { describe, expect, it } from 'vitest'

import { collectTwinConfigIssues } from '../src/issues'
import { normalizeTwinConfig } from '../src/normalize'

/** 验证重复标识、悬空引用与几何异常的诊断输出。 */
describe('collectTwinConfigIssues', () => {
  /** 验证信息牌视点列表去重及悬空引用路径报告。 */
  it('信息牌显示视点去重，失配引用指出字段位置', () => {
    const config = normalizeTwinConfig({
      panels: [{ id: 'p', cameraIds: [' gone ', 'gone'] }],
    })
    expect(config.panels[0]?.cameraIds).toEqual(['gone'])
    expect(collectTwinConfigIssues(config)).toContainEqual(
      expect.objectContaining({
        entityId: 'p',
        path: 'panels[0].cameraIds[0]',
      }),
    )
  })

  /** 验证锚点直达部件详情的悬空引用诊断。 */
  it('锚点可直达部件详情；悬空目标保留身份并报出配置路径', () => {
    const config = normalizeTwinConfig({
      parts: [{ id: 'pump', detail: { fields: [{ key: 'p' }] } }],
      anchors: [
        { id: 'readout', detailPartId: 'pump' },
        { id: 'missing', detailPartId: 'gone' },
      ],
    })
    const issues = collectTwinConfigIssues(config)
    expect(issues.map((i) => i.kind)).toEqual(['dangling-anchor-detail'])
    expect(issues[0]?.path).toBe('anchors[1].detailPartId')
  })

  /** 验证合法配置不产出任何诊断问题。 */
  it('干净的配置没有问题', () => {
    const config = normalizeTwinConfig({
      parts: [{ id: 'p1', nodes: ['a'] }],
      anchors: [{ id: 'a1' }],
    })
    expect(collectTwinConfigIssues(config)).toEqual([])
  })

  /** 验证重复部件标识按后出现项逐条报出。 */
  it('重复的部件 id 逐条报出，只报后出现的那个', () => {
    const config = normalizeTwinConfig({
      parts: [{ id: 'p1' }, { id: 'p1' }, { id: 'p1' }],
    })
    expect(collectTwinConfigIssues(config)).toEqual([
      {
        kind: 'duplicate-id',
        entityId: 'p1',
        path: 'parts[1].id',
        detail: '同一个 id 出现两次，缝合实时值时后者会覆盖前者',
      },
      {
        kind: 'duplicate-id',
        entityId: 'p1',
        path: 'parts[2].id',
        detail: '同一个 id 出现两次，缝合实时值时后者会覆盖前者',
      },
    ])
  })

  /** 验证信息牌与部件详情中重复字段键的诊断。 */
  it('同一张牌或同一份部件详情里字段 key 重复时报出来', () => {
    const config = normalizeTwinConfig({
      panels: [{ id: 'm1', fields: [{ key: 'f1' }, { key: 'f1' }] }],
      parts: [
        {
          id: 'p1',
          click: { near: 'detail' },
          detail: { fields: [{ key: 't' }, { key: 'u' }, { key: 't' }] },
        },
      ],
    })
    const issues = collectTwinConfigIssues(config).filter(
      (issue) => issue.kind === 'duplicate-field-key',
    )
    expect(issues.map((issue) => [issue.entityId, issue.path])).toEqual([
      ['m1', 'panels[0].fields[1].key'],
      ['p1', 'parts[0].detail.fields[2].key'],
    ])
  })

  /** 验证视点切换列表中的悬空视点诊断。 */
  it('视点切换条列到一个不存在的视点时报出来', () => {
    const config = normalizeTwinConfig({
      cameras: [{ id: 'c1' }],
      viewpoints: { items: ['c1', 'c-gone'] },
    })
    expect(collectTwinConfigIssues(config)).toEqual([
      {
        kind: 'dangling-camera',
        entityId: 'c-gone',
        path: 'viewpoints.items[1]',
        detail: '找不到视点 c-gone，切换条上会少这一个',
      },
    ])
  })

  /** 验证空视点切换列表不触发悬空引用诊断。 */
  it('切换条为空表示按文档序全显示，不是悬空', () => {
    const config = normalizeTwinConfig({ cameras: [{ id: 'c1' }] })
    expect(collectTwinConfigIssues(config)).toEqual([])
  })

  /** 验证信息牌指向不存在锚点的悬空诊断。 */
  it('信息牌指到不存在的锚点时报出来，并说明它会退回自己的坐标', () => {
    const config = normalizeTwinConfig({
      anchors: [{ id: 'a1' }],
      panels: [{ id: 'p1', anchorId: 'gone' }],
    })
    expect(collectTwinConfigIssues(config)).toEqual([
      {
        kind: 'dangling-anchor',
        entityId: 'p1',
        path: 'panels[0].anchorId',
        detail: '找不到锚点 gone，这张牌会退回自己的坐标',
      },
    ])
  })

  /** 验证未设置锚点的信息牌不触发悬空诊断。 */
  it('没填锚点的牌不算悬空——它用的是自己的坐标', () => {
    const config = normalizeTwinConfig({ panels: [{ id: 'p1' }] })
    expect(
      collectTwinConfigIssues(config).filter(
        (issue) => issue.kind === 'dangling-anchor',
      ),
    ).toEqual([])
  })

  /** 验证能量流路径中的悬空锚点报告具体槽位路径。 */
  it('能量流路径上的悬空点带上具体槽位', () => {
    const config = normalizeTwinConfig({
      anchors: [{ id: 'a1' }, { id: 'a2' }],
      flows: [{ id: 'f1', pathAnchors: ['a1', 'gone', 'a2'] }],
    })
    const paths = collectTwinConfigIssues(config).map((issue) => issue.path)
    expect(paths).toEqual(['flows[0].pathAnchors[1]'])
  })

  /** 验证有效路径点不足两个的能量流诊断。 */
  it('可解析点不足两个的流单独报一条', () => {
    const config = normalizeTwinConfig({
      anchors: [{ id: 'a1' }],
      flows: [{ id: 'f1', pathAnchors: ['a1'] }],
    })
    expect(collectTwinConfigIssues(config).map((issue) => issue.kind)).toEqual([
      'flow-too-short',
    ])
  })

  /** 验证相邻重复锚点合并计为单个路径点。 */
  it('紧挨着重复的同一个锚点只算一个点', () => {
    const config = normalizeTwinConfig({
      anchors: [{ id: 'a1' }],
      flows: [{ id: 'f1', pathAnchors: ['a1', 'a1'] }],
    })
    expect(collectTwinConfigIssues(config).map((issue) => issue.kind)).toEqual([
      'flow-too-short',
    ])
  })

  /** 验证往返路径能量流不触发过短诊断。 */
  it('往返的流不报太短', () => {
    const config = normalizeTwinConfig({
      anchors: [{ id: 'a1' }, { id: 'a2' }],
      flows: [{ id: 'f1', pathAnchors: ['a1', 'a2', 'a1'] }],
    })
    expect(collectTwinConfigIssues(config)).toEqual([])
  })

  /** 验证含两个有效锚点的能量流不触发过短诊断。 */
  it('两个点都在时不报太短', () => {
    const config = normalizeTwinConfig({
      anchors: [{ id: 'a1' }, { id: 'a2' }],
      flows: [{ id: 'f1', pathAnchors: ['a1', 'a2'] }],
    })
    expect(collectTwinConfigIssues(config)).toEqual([])
  })

  /** 验证锚点重复标识诊断排在部件诊断之后。 */
  it('锚点的重复 id 同样报出，且排在部件之后', () => {
    const config = normalizeTwinConfig({
      parts: [{ id: 'p1' }, { id: 'p1' }],
      anchors: [{ id: 'a1' }, { id: 'a1' }],
    })
    expect(collectTwinConfigIssues(config).map((issue) => issue.path)).toEqual([
      'parts[1].id',
      'anchors[1].id',
    ])
  })
})

/** 验证状态染色与图形字段量程相关的诊断规则。 */
describe('状态染色的两条', () => {
  /** 验证分档取色模式未配置档位时的诊断。 */
  it('开了分档取色却一档都没配，单独报一条', () => {
    const config = normalizeTwinConfig({
      parts: [{ id: 'p1', tint: { mode: 'stops', stops: [] } }],
    })

    expect(collectTwinConfigIssues(config)).toEqual([
      {
        kind: 'tint-no-stops',
        entityId: 'p1',
        path: 'parts[0].tint.stops',
        detail: '一档都没配，这个部件的颜色永远只会是回落色',
      },
    ])
  })

  /** 验证渐变染色模式不要求档位配置。 */
  it('渐变模式不要求档位，不误报', () => {
    const config = normalizeTwinConfig({
      parts: [{ id: 'p1', tint: { mode: 'gradient' } }],
    })

    expect(collectTwinConfigIssues(config)).toEqual([])
  })

  /** 验证未配置染色的部件不触发染色诊断。 */
  it('没配染色的部件当然也不报', () => {
    expect(
      collectTwinConfigIssues(normalizeTwinConfig({ parts: [{}] })),
    ).toEqual([])
  })

  /** 验证区间染色档位上下界倒置或相等时的诊断。 */
  it('上界不大于下界的那一档报出来，指到具体是第几档', () => {
    const config = normalizeTwinConfig({
      parts: [
        {
          id: 'p1',
          tint: {
            stops: [
              { id: 'ok', match: 'range', from: 0, to: 60 },
              { id: 'bad', match: 'range', from: 80, to: 80 },
            ],
          },
        },
      ],
    })

    expect(collectTwinConfigIssues(config).map((issue) => issue.path)).toEqual([
      'parts[0].tint.stops[1]',
    ])
  })

  /** 验证单端区间与等值档不触发空区间诊断。 */
  it('只设一端的区间不算空，等值档也不进这条判定', () => {
    const config = normalizeTwinConfig({
      parts: [
        {
          id: 'p1',
          tint: {
            stops: [
              { id: 'a', match: 'range', from: 80 },
              { id: 'b', match: 'range', to: 10 },
              { id: 'c', match: 'equals', equals: '1' },
            ],
          },
        },
      ],
    })

    expect(collectTwinConfigIssues(config)).toEqual([])
  })

  /** 验证图形字段量程上限不大于下限时的诊断。 */
  it('图形字段的量程上限不大于下限时报出来，指到具体是第几个字段', () => {
    const config = normalizeTwinConfig({
      panels: [
        {
          id: 'panel-1',
          fields: [
            { key: 'ok', kind: 'bar', min: 0, max: 100 },
            { key: 'bad', kind: 'gauge', min: 80, max: 20 },
          ],
        },
      ],
    })

    expect(collectTwinConfigIssues(config)).toEqual([
      {
        kind: 'panel-empty-range',
        entityId: 'panel-1',
        path: 'panels[0].fields[1].max',
        detail: '量程上限 20 不大于下限 80，这个字段会退回纯文本',
      },
    ])
  })

  /** 验证不使用量程的字段类型不触发空量程诊断。 */
  it('不吃量程的画法不进这条判定', () => {
    const config = normalizeTwinConfig({
      panels: [
        {
          id: 'panel-1',
          fields: [{ key: 'a', kind: 'text', min: 80, max: 20 }],
        },
      ],
    })

    expect(collectTwinConfigIssues(config)).toEqual([])
  })
})
