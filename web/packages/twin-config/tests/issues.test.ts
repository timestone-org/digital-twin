/**
 * @fileoverview 锁住「归一化不吞、由这里响亮报出」的三类错误：重复 id、悬空引用、
 * 画不出来的元素。三样都不会让渲染报错——一个让实时值被同名实体盖掉，一个让牌
 * 悄悄退回原点，一个让配好的流在画面上根本不出现。
 */
import { describe, expect, it } from 'vitest'

import { collectTwinConfigIssues } from '../src/issues'
import { normalizeTwinConfig } from '../src/normalize'

describe('collectTwinConfigIssues', () => {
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

  it('干净的配置没有问题', () => {
    const config = normalizeTwinConfig({
      parts: [{ id: 'p1', nodes: ['a'] }],
      anchors: [{ id: 'a1' }],
    })
    expect(collectTwinConfigIssues(config)).toEqual([])
  })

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

  // ⚠ 实时值按「牌 id::字段 key」缝：key 重复的两个字段显示同一个读数，重映射还会把绑定叠到一起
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

  it('切换条为空表示按文档序全显示，不是悬空', () => {
    const config = normalizeTwinConfig({ cameras: [{ id: 'c1' }] })
    expect(collectTwinConfigIssues(config)).toEqual([])
  })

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

  it('没填锚点的牌不算悬空——它用的是自己的坐标', () => {
    const config = normalizeTwinConfig({ panels: [{ id: 'p1' }] })
    expect(
      collectTwinConfigIssues(config).filter(
        (issue) => issue.kind === 'dangling-anchor',
      ),
    ).toEqual([])
  })

  it('能量流路径上的悬空点带上具体槽位', () => {
    const config = normalizeTwinConfig({
      anchors: [{ id: 'a1' }, { id: 'a2' }],
      flows: [{ id: 'f1', pathAnchors: ['a1', 'gone', 'a2'] }],
    })
    const paths = collectTwinConfigIssues(config).map((issue) => issue.path)
    expect(paths).toEqual(['flows[0].pathAnchors[1]'])
  })

  // ⚠ 一条线至少要两点：不报的话用户看到的是「配了一条流但画面上什么都没有」
  it('可解析点不足两个的流单独报一条', () => {
    const config = normalizeTwinConfig({
      anchors: [{ id: 'a1' }],
      flows: [{ id: 'f1', pathAnchors: ['a1'] }],
    })
    expect(collectTwinConfigIssues(config).map((issue) => issue.kind)).toEqual([
      'flow-too-short',
    ])
  })

  // ⚠ 路径允许重复锚点（往返、回环），但紧挨着的同一站只算一个点，画出来仍是一个点
  it('紧挨着重复的同一个锚点只算一个点', () => {
    const config = normalizeTwinConfig({
      anchors: [{ id: 'a1' }],
      flows: [{ id: 'f1', pathAnchors: ['a1', 'a1'] }],
    })
    expect(collectTwinConfigIssues(config).map((issue) => issue.kind)).toEqual([
      'flow-too-short',
    ])
  })

  it('往返的流不报太短', () => {
    const config = normalizeTwinConfig({
      anchors: [{ id: 'a1' }, { id: 'a2' }],
      flows: [{ id: 'f1', pathAnchors: ['a1', 'a2', 'a1'] }],
    })
    expect(collectTwinConfigIssues(config)).toEqual([])
  })

  it('两个点都在时不报太短', () => {
    const config = normalizeTwinConfig({
      anchors: [{ id: 'a1' }, { id: 'a2' }],
      flows: [{ id: 'f1', pathAnchors: ['a1', 'a2'] }],
    })
    expect(collectTwinConfigIssues(config)).toEqual([])
  })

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

describe('状态染色的两条', () => {
  // ⚠ 不报的话，用户看到的是「绑了点位、值也在变，颜色却一动不动」，
  //   而那与点位根本没通表现完全一样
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

  it('渐变模式不要求档位，不误报', () => {
    const config = normalizeTwinConfig({
      parts: [{ id: 'p1', tint: { mode: 'gradient' } }],
    })

    expect(collectTwinConfigIssues(config)).toEqual([])
  })

  it('没配染色的部件当然也不报', () => {
    expect(
      collectTwinConfigIssues(normalizeTwinConfig({ parts: [{}] })),
    ).toEqual([])
  })

  // ⚠ 上界不含，所以 from === to 也是空区间——两个数字并排摆着看不出问题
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

  // ⚠ 渲染层遇到颠倒的量程退回纯文本：图形安静地不见了，而配置里明明配着，
  //   不报出来用户只会以为是画法没生效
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

  // ⚠ 不吃量程的画法配着颠倒的量程也无所谓：报出来只会变成一堆噪音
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
