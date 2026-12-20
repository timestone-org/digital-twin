/** @fileoverview 自动漫游轨迹悬空视点与站点数量不足诊断测试。 */
import { describe, expect, it } from 'vitest'

import { collectTwinConfigIssues } from '../src/issues'
import { normalizeTwinConfig } from '../src/normalize'

// 测试用双视点集合
const TWO_CAMERAS = [
  { id: 'c1', position: [10, 0, 0], target: [0, 0, 0] },
  { id: 'c2', position: [0, 0, 10], target: [0, 0, 0] },
]

/** 验证漫游轨迹悬空视点引用的诊断输出。 */
describe('轨迹上的悬空视点', () => {
  /** 验证悬空视点引用带上具体轨迹槽位路径。 */
  it('指到不存在的视点时带上具体槽位报出来', () => {
    const config = normalizeTwinConfig({
      cameras: TWO_CAMERAS,
      roamTour: { enabled: true, items: ['c1', '没了', 'c2'] },
    })
    const issues = collectTwinConfigIssues(config)
    expect(issues).toHaveLength(1)
    expect(issues[0]).toMatchObject({
      kind: 'dangling-camera',
      entityId: '没了',
      path: 'roamTour.items[1]',
    })
  })

  /** 验证漫游轨迹与视点切换控件分别报告各自的悬空路径。 */
  it('轨迹与视点切换各报各的，路径分得开', () => {
    const config = normalizeTwinConfig({
      cameras: TWO_CAMERAS,
      viewpoints: { items: ['丢了'] },
      roamTour: { enabled: true, items: ['c1', 'c2', '没了'] },
    })
    expect(collectTwinConfigIssues(config).map((issue) => issue.path)).toEqual([
      'viewpoints.items[0]',
      'roamTour.items[2]',
    ])
  })

  /** 验证关闭漫游开关时仍报告悬空视点引用。 */
  it('轨迹没开也照样报悬空——配置本身就是错的', () => {
    const config = normalizeTwinConfig({
      cameras: TWO_CAMERAS,
      roamTour: { enabled: false, items: ['c1', '没了'] },
    })
    expect(collectTwinConfigIssues(config).map((issue) => issue.kind)).toEqual([
      'dangling-camera',
    ])
  })
})

/** 验证启用漫游但可用站点不足两站的诊断规则。 */
describe('凑不够两站的轨迹', () => {
  /** 验证开启漫游且仅有一站时报告站点过短。 */
  it('开了漫游却只有一站时单独报一条', () => {
    const config = normalizeTwinConfig({
      cameras: TWO_CAMERAS,
      roamTour: { enabled: true, items: ['c1'] },
    })
    const issues = collectTwinConfigIssues(config)
    expect(issues).toHaveLength(1)
    expect(issues[0]).toMatchObject({
      kind: 'roam-too-short',
      path: 'roamTour.items',
    })
  })

  /** 验证悬空导致不足两站时同时报告两类问题。 */
  it('两站里有一站悬空时，悬空与太短两条都报', () => {
    const config = normalizeTwinConfig({
      cameras: TWO_CAMERAS,
      roamTour: { enabled: true, items: ['c1', '没了'] },
    })
    expect(collectTwinConfigIssues(config).map((issue) => issue.kind)).toEqual([
      'dangling-camera',
      'roam-too-short',
    ])
  })

  /** 验证关闭漫游时不报告站点过短。 */
  it('没开漫游时不报太短——空轨迹是正常的未配置态', () => {
    const config = normalizeTwinConfig({
      cameras: TWO_CAMERAS,
      roamTour: { enabled: false, items: [] },
    })
    expect(collectTwinConfigIssues(config)).toEqual([])
  })

  /** 验证具备两站可用视点时不报告任何问题。 */
  it('两站都在时一条都不报', () => {
    const config = normalizeTwinConfig({
      cameras: TWO_CAMERAS,
      roamTour: { enabled: true, items: ['c1', 'c2'] },
    })
    expect(collectTwinConfigIssues(config)).toEqual([])
  })
})

/** 验证退化视点被排除后的站点数量不足诊断。 */
describe('轨迹上解不出姿态的视点', () => {
  /** 验证仅剩一站有效姿态视点时报告站点过短。 */
  it('只剩一站可用时报凑不够两站', () => {
    const config = normalizeTwinConfig({
      cameras: [...TWO_CAMERAS, { id: 'blank' }],
      roamTour: { enabled: true, items: ['c1', 'blank'] },
    })
    expect(collectTwinConfigIssues(config).map((issue) => issue.kind)).toEqual([
      'roam-too-short',
    ])
  })
})
