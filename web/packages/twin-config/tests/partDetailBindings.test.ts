/** @fileoverview 部件详情字段的绑定行、重映射、读值缝合与点击详情诊断测试。 */
import { describe, expect, it } from 'vitest'

import {
  remapTwinBindings,
  twinBindingRows,
  twinRowLabels,
  twinRowsOfEntity,
} from '../src/bindingRows'
import {
  TWIN_PART_FIELD_BINDING_KEY,
  partFieldRowFieldKey,
} from '../src/constants'
import { collectTwinConfigIssues } from '../src/issues'
import { normalizeTwinConfig } from '../src/normalize'
import { flattenPartFields } from '../src/partFields'
import { stitchPartFieldValues } from '../src/twinMath'
import type { TwinConfig } from '../src/types'

/**
 * 将原始配置对象归一化为孪生配置。
 *
 * @param raw 原始配置对象。
 */
function configOf(raw: Record<string, unknown>): TwinConfig {
  return normalizeTwinConfig(raw)
}

// 含双部件详情字段的基础测试配置
const TWO_PARTS = {
  parts: [
    {
      id: 'shop',
      name: '车间',
      detail: { fields: [{ key: 'p', label: '功率' }] },
    },
    {
      id: 'pump',
      name: '泵组',
      detail: { fields: [{ key: 'p', label: '功率' }, { key: 'q' }] },
    },
  ],
}

/** 部件详情绑定行生成与命名测试。 */
describe('部件详情绑定行', () => {
  /** 验证字段绑定行键按文档顺序生成。 */
  it('每个字段一行，fieldKey 按扁平化后的文档序', () => {
    const rows = twinBindingRows(configOf(TWO_PARTS)).filter(
      (row) => row.slotKey === TWIN_PART_FIELD_BINDING_KEY,
    )

    expect(rows.map((row) => row.fieldKey)).toEqual([
      partFieldRowFieldKey(0),
      partFieldRowFieldKey(1),
      partFieldRowFieldKey(2),
    ])
  })

  /** 验证行名拼接规则及字段标签缺省回退。 */
  it('行名是「部件名 · 字段标签」，标签空着退回字段 key', () => {
    const labels = twinRowLabels(configOf(TWO_PARTS))

    expect(labels[partFieldRowFieldKey(0)]?.title).toBe('车间 · 功率')
    expect(labels[partFieldRowFieldKey(2)]?.title).toBe('泵组 · q')
  })

  /** 验证部件名为空时行名回退到部件标识。 */
  it('部件名空着时行名退回部件 id', () => {
    const labels = twinRowLabels(
      configOf({
        parts: [{ id: 'p1', detail: { fields: [{ key: 'a', label: 'A' }] } }],
      }),
    )

    expect(labels[partFieldRowFieldKey(0)]).toEqual({
      title: 'p1 · A',
      id: 'p1::a',
    })
  })

  /** 验证详情字段与状态染色槽位行号相互独立。 */
  it('详情字段与状态染色是两个槽，行号各数各的', () => {
    const config = configOf({
      parts: [
        {
          id: 'a',
          tint: { mode: 'stops' },
          detail: { fields: [{ key: 'x' }] },
        },
        { id: 'b', detail: { fields: [{ key: 'y' }] } },
      ],
    })

    expect(twinRowsOfEntity(config, 'parts', 'b')).toEqual({
      partValues: [],
      partEffectValues: [],
      partFieldValues: [1],
    })
  })

  /** 验证不弹窗的部件仍保留详情字段绑定行。 */
  it('配了字段却不弹窗的部件照样占行——按动作过滤会把绑定整片丢掉', () => {
    const rows = twinBindingRows(
      configOf({
        parts: [
          {
            id: 'p1',
            click: { near: 'none' },
            detail: { fields: [{ key: 'a' }] },
          },
        ],
      }),
    ).filter((row) => row.slotKey === TWIN_PART_FIELD_BINDING_KEY)

    expect(rows).toHaveLength(1)
  })
})

/** 部件详情绑定重映射测试。 */
describe('部件详情绑定重映射', () => {
  /** 验证删除前序部件后绑定索引前移。 */
  it('删掉前一个部件后，后面那些行整体前移，绑定跟着搬', () => {
    const before = configOf(TWO_PARTS)
    const after = configOf({ parts: [TWO_PARTS.parts[1]] })
    const bindings = [
      { fieldKey: partFieldRowFieldKey(1), pointId: 'x' },
      { fieldKey: partFieldRowFieldKey(2), pointId: 'y' },
    ]

    expect(remapTwinBindings(before, after, bindings)).toEqual([
      { fieldKey: partFieldRowFieldKey(0), pointId: 'x' },
      { fieldKey: partFieldRowFieldKey(1), pointId: 'y' },
    ])
  })

  /** 验证删除字段时丢弃对应绑定并保留后续映射。 */
  it('字段没了的那一行整条丢弃，不留着把后面又推错一格', () => {
    const before = configOf(TWO_PARTS)
    const after = configOf({
      parts: [
        TWO_PARTS.parts[0],
        { ...TWO_PARTS.parts[1], detail: { fields: [{ key: 'q' }] } },
      ],
    })
    const bindings = [
      { fieldKey: partFieldRowFieldKey(1), pointId: 'gone' },
      { fieldKey: partFieldRowFieldKey(2), pointId: 'kept' },
    ]

    expect(remapTwinBindings(before, after, bindings)).toEqual([
      { fieldKey: partFieldRowFieldKey(1), pointId: 'kept' },
    ])
  })
})

/** 部件详情实时值缝合测试。 */
describe('部件详情实时值缝合', () => {
  /** 验证输入行按扁平化字段顺序对齐。 */
  it('第 i 行喂扁平化后的第 i 个字段', () => {
    const config = configOf(TWO_PARTS)
    const values = stitchPartFieldValues(flattenPartFields(config.parts), [
      { value: 1 },
      { value: 2 },
      { value: 3 },
    ])

    expect(values).toEqual({
      'shop::p': { value: 1 },
      'pump::p': { value: 2 },
      'pump::q': { value: 3 },
    })
  })

  /** 验证空输入返回共享空对象引用。 */
  it('没有值的行不产出条目，全空时给同一个冻结空引用', () => {
    const config = configOf(TWO_PARTS)
    const first = stitchPartFieldValues(flattenPartFields(config.parts), [])
    const second = stitchPartFieldValues(flattenPartFields(config.parts), null)

    expect(first).toBe(second)
  })

  /** 验证部件列表缺席时返回空对象。 */
  it('部件缺席时不炸，直接给空', () => {
    expect(stitchPartFieldValues(undefined, [{ value: 1 }])).toEqual({})
  })
})

/** 部件点击动作与详情配置诊断测试。 */
describe('部件点击与详情诊断', () => {
  /** 验证所选取景来源缺失目标时产出诊断。 */
  it.each([
    { viewSource: 'snapshot', view: null, cameraId: 'valid' },
    {
      viewSource: 'snapshot',
      view: { position: [0, 0, 0], target: [0, 0, 0] },
      cameraId: 'valid',
    },
    { viewSource: 'camera', view: { position: [1, 2, 3] }, cameraId: '' },
  ])('所选来源 $viewSource 缺少目标时不能被备用配置掩盖', (click) => {
    const issues = collectTwinConfigIssues(
      configOf({
        cameras: [{ id: 'valid', position: [3, 4, 5] }],
        parts: [{ id: 'p1', click: { near: 'view', ...click } }],
      }),
    )
    expect(issues).toEqual([
      expect.objectContaining({ kind: 'part-focus-no-target' }),
    ])
  })

  /** 验证快照模式不受无效备用视点影响。 */
  it('采用快照时备用视点已删除不会误报当前取景不可用', () => {
    const issues = collectTwinConfigIssues(
      configOf({
        parts: [
          {
            id: 'p1',
            click: {
              near: 'view',
              viewSource: 'snapshot',
              view: { position: [1, 2, 3] },
              cameraId: 'gone',
            },
          },
        ],
      }),
    )
    expect(issues).toEqual([])
  })

  /** 验证近距取景缺少目标时定位到对应路径。 */
  it('普通点击缺少切换目标时定位到近距动作', () => {
    const issues = collectTwinConfigIssues(
      configOf({ parts: [{ id: 'p1', click: { near: 'view' } }] }),
    )

    expect(issues).toEqual([
      expect.objectContaining({
        kind: 'part-focus-no-target',
        entityId: 'p1',
        path: 'parts[0].click.near',
      }),
    ])
  })

  /** 验证存在取景目标时不强制要求远近分界。 */
  it.each(['approach', 'view'])(
    '普通点击配置了目标时无需远近分界，远距动作 %s 不影响诊断',
    (far) => {
      const issues = collectTwinConfigIssues(
        configOf({
          parts: [
            {
              id: 'p1',
              click: { near: 'view', far, view: { position: [1, 2, 3] } },
            },
          ],
        }),
      )

      expect(issues).toEqual([])
    },
  )

  /** 验证远距取景引用失效视点时产出诊断。 */
  it('远距取景指到已删的视点时报出来，否则只表现为飞错了地方', () => {
    const issues = collectTwinConfigIssues(
      configOf({ parts: [{ id: 'p1', click: { cameraId: 'gone' } }] }),
    )

    expect(issues).toEqual([
      expect.objectContaining({
        kind: 'dangling-part-camera',
        entityId: 'p1',
        path: 'parts[0].click.cameraId',
      }),
    ])
  })

  /** 验证远距取景缺少目标配置时产出诊断。 */
  it('选了「飞到取景」却没存机位也没挑视点时报出来', () => {
    const issues = collectTwinConfigIssues(
      configOf({
        parts: [
          {
            id: 'p1',
            click: { far: 'view' },
            clickDistance: { farThreshold: { ref: 'orbit', value: 20 } },
          },
        ],
      }),
    )

    expect(issues).toEqual([
      expect.objectContaining({
        kind: 'part-focus-no-target',
        entityId: 'p1',
        path: 'parts[0].click.far',
      }),
    ])
  })

  /** 验证配置机位快照后不报缺失目标。 */
  it('存了机位就不报「没配全」', () => {
    const issues = collectTwinConfigIssues(
      configOf({
        parts: [
          {
            id: 'p1',
            click: { far: 'view', view: { position: [1, 2, 3] } },
            clickDistance: { farThreshold: { ref: 'orbit', value: 20 } },
          },
        ],
      }),
    )

    expect(issues).toEqual([])
  })

  /** 验证配置远距取景但缺少远近分界时产出诊断。 */
  it('配了远距取景却没配远近分界时报出来', () => {
    const issues = collectTwinConfigIssues(
      configOf({
        parts: [
          { id: 'p1', click: { far: 'view', view: { position: [1, 2, 3] } } },
        ],
      }),
    )

    expect(issues).toEqual([
      expect.objectContaining({
        kind: 'part-far-unreachable',
        entityId: 'p1',
        path: 'parts[0].clickDistance.farThreshold',
      }),
    ])
  })

  /** 验证配置详情字段但不可弹窗时产出诊断。 */
  it('配了详情字段却不弹窗时报出来——那些字段占着绑定行却永远看不到', () => {
    const issues = collectTwinConfigIssues(
      configOf({
        parts: [
          {
            id: 'p1',
            click: { near: 'none' },
            detail: { fields: [{ key: 'a' }] },
          },
        ],
      }),
    )

    expect(issues).toEqual([
      expect.objectContaining({
        kind: 'part-detail-unreachable',
        entityId: 'p1',
        path: 'parts[0].click.near',
      }),
    ])
  })

  /** 验证启用弹窗但无字段时产出诊断。 */
  it('要弹窗却一个字段都没配时报出来', () => {
    const issues = collectTwinConfigIssues(
      configOf({ parts: [{ id: 'p1', click: { near: 'detail' } }] }),
    )

    expect(issues).toEqual([
      expect.objectContaining({
        kind: 'part-detail-empty',
        entityId: 'p1',
        path: 'parts[0].detail.fields',
      }),
    ])
  })

  /** 验证弹窗与字段同时配置时不产出诊断。 */
  it('配好字段又开了弹窗就一条都不报', () => {
    const issues = collectTwinConfigIssues(
      configOf({
        parts: [
          {
            id: 'p1',
            click: { near: 'detail' },
            detail: { fields: [{ key: 'a' }] },
          },
        ],
      }),
    )

    expect(issues).toEqual([])
  })

  /** 验证默认远距动作不要求配置分界。 */
  it('远档留在缺省的「框进画面」时不因为没分界报警', () => {
    const issues = collectTwinConfigIssues(configOf({ parts: [{ id: 'p1' }] }))

    expect(issues).toEqual([])
  })
})
