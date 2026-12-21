/** @fileoverview 空调与空间接口的请求契约测试。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import * as client from '@/api/client'
import * as hvac from '@/api/hvac'
import { PLATFORM_BASE_URL } from '@/config/app'

let requestMock: ReturnType<typeof vi.fn<typeof client.request>>

beforeEach(() => {
  requestMock = vi
    .fn<typeof client.request>()
    .mockResolvedValue({ items: [], page: 1, size: 20, total: 0 })
  vi.spyOn(client, 'request').mockImplementation(requestMock)
  vi.spyOn(client, 'requestData').mockImplementation(requestMock)
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** 读取最近一次请求调用的路径与选项。 */
function call(): [string, Record<string, unknown>] {
  const args = requestMock.mock.calls.at(-1)
  return [args?.[0] as string, (args?.[1] ?? {}) as Record<string, unknown>]
}

const FROM = '2026-08-12T00:00:00.000Z' // 示例查询起始时间
const TO = '2026-08-12T06:00:00.000Z' // 示例查询结束时间

/** 平台前缀校验测试。 */
describe('每一条都打 platform 前缀', () => {
  /** 验证各接口调用均使用平台前缀。 */
  it.each([
    ['listWorkshops', () => hvac.listWorkshops()],
    ['createWorkshop', () => hvac.createWorkshop('东车间')],
    ['updateWorkshop', () => hvac.updateWorkshop('w1', '西车间')],
    ['deleteWorkshop', () => hvac.deleteWorkshop('w1')],
    ['listRooms', () => hvac.listRooms()],
    ['createRoom', () => hvac.createRoom({ workshop_id: 'w1', name: '房' })],
    ['updateRoom', () => hvac.updateRoom('r1', { name: '房' })],
    ['deleteRoom', () => hvac.deleteRoom('r1')],
    ['listAcUnits', () => hvac.listAcUnits()],
    [
      'createAcUnit',
      () => hvac.createAcUnit({ serial: 'A', name: '机', room_id: 'r1' }),
    ],
    ['updateAcUnit', () => hvac.updateAcUnit('a1', { name: '机' })],
    ['deleteAcUnit', () => hvac.deleteAcUnit('a1')],
    ['relocateAcUnits', () => hvac.relocateAcUnits(['a1'], 'r1')],
    ['listAcDatasets', () => hvac.listAcDatasets()],
    ['listAcSourceObjects', () => hvac.listAcSourceObjects('raw_minute')],
    ['listRawSamples', () => hvac.listRawSamples('a1', { from: FROM, to: TO })],
    [
      'getRawSeries',
      () => hvac.getRawSeries('a1', { from: FROM, to: TO, metrics: ['m'] }),
    ],
    ['listAcDataBindings', () => hvac.listAcDataBindings('a1')],
    ['putAcDataBinding', () => hvac.putAcDataBinding('a1', 'raw_minute', 'V1')],
    ['deleteAcDataBinding', () => hvac.deleteAcDataBinding('a1', 'raw_minute')],
    ['listStartupEpisodes', () => hvac.listStartupEpisodes('r1')],
    ['getStartupBatches', () => hvac.getStartupBatches('r1')],
    [
      'rebuildStartupBatches',
      () =>
        hvac.rebuildStartupBatches('r1', {
          window_start: FROM,
          window_end: TO,
        }),
    ],
    ['putStartupExclusion', () => hvac.putStartupExclusion('r1', FROM, '异常')],
    ['deleteStartupExclusion', () => hvac.deleteStartupExclusion('r1', FROM)],
  ])('%s', async (_name, invoke) => {
    await invoke()
    expect(call()[1].baseUrl).toBe(PLATFORM_BASE_URL)
  })
})

/** 车间接口测试。 */
describe('车间接口', () => {
  /** 验证车间列表的分页与关键字查询。 */
  it('列表带分页与关键字', async () => {
    await hvac.listWorkshops({ q: '东', size: 200 })
    const [path, options] = call()
    expect(path).toBe('/workshops')
    expect(options.query).toEqual({ q: '东', size: 200 })
  })

  /** 验证新建车间请求。 */
  it('建车间用 POST，只送名字', async () => {
    await hvac.createWorkshop('东车间')
    const [path, options] = call()
    expect(path).toBe('/workshops')
    expect(options.method).toBe('POST')
    expect(options.body).toEqual({ name: '东车间' })
  })

  /** 验证更新车间名称请求。 */
  it('改名用 PATCH', async () => {
    await hvac.updateWorkshop('w1', '西车间')
    const [path, options] = call()
    expect(path).toBe('/workshops/w1')
    expect(options.method).toBe('PATCH')
  })

  /** 验证删除车间请求。 */
  it('删除用 DELETE', async () => {
    await hvac.deleteWorkshop('w1')
    expect(call()[1].method).toBe('DELETE')
  })
})

/** 房间接口测试。 */
describe('房间接口', () => {
  /** 验证房间列表支持按车间筛选。 */
  it('列表能按车间过滤', async () => {
    await hvac.listRooms({ workshop_id: 'w1', size: 200 })
    const [path, options] = call()
    expect(path).toBe('/rooms')
    expect(options.query).toEqual({ workshop_id: 'w1', size: 200 })
  })

  /** 验证新建房间携带所属车间。 */
  it('建房间要带车间', async () => {
    await hvac.createRoom({ workshop_id: 'w1', name: '注塑房' })
    const [path, options] = call()
    expect(path).toBe('/rooms')
    expect(options.body).toEqual({ workshop_id: 'w1', name: '注塑房' })
  })

  /** 验证房间变更所属车间请求。 */
  it('整间房换车间也走 PATCH', async () => {
    await hvac.updateRoom('r1', { workshop_id: 'w2' })
    const [path, options] = call()
    expect(path).toBe('/rooms/r1')
    expect(options.body).toEqual({ workshop_id: 'w2' })
  })
})

/** 空调接口测试。 */
describe('空调接口', () => {
  /** 验证空调列表的多维度筛选参数。 */
  it('列表带三个过滤维度', async () => {
    await hvac.listAcUnits({ q: 'AC', workshop_id: 'w1', room_id: 'r1' })
    const [path, options] = call()
    expect(path).toBe('/ac-units')
    expect(options.query).toEqual({
      q: 'AC',
      workshop_id: 'w1',
      room_id: 'r1',
    })
  })

  /** 验证新建空调档请求载荷。 */
  it('建档要带序号、名称与房间', async () => {
    await hvac.createAcUnit({
      serial: 'AC-A-101',
      name: '东侧机',
      room_id: 'r1',
    })
    const [path, options] = call()
    expect(path).toBe('/ac-units')
    expect(options.method).toBe('POST')
    expect(options.body).toEqual({
      serial: 'AC-A-101',
      name: '东侧机',
      room_id: 'r1',
    })
  })

  /** 验证空调批量改派请求契约。 */
  it('批量改派是动作端点，冒号写错只会在运行时 404', async () => {
    await hvac.relocateAcUnits(['a1', 'a2'], 'r2')
    const [path, options] = call()
    expect(path).toBe('/ac-units:relocate')
    expect(options.method).toBe('POST')
    expect(options.body).toEqual({
      ac_unit_ids: ['a1', 'a2'],
      room_id: 'r2',
    })
  })
})

/** 数据集目录接口测试。 */
describe('数据集目录', () => {
  /** 验证数据集目录请求路径。 */
  it('目录是全局的，不挂在某台空调下', async () => {
    await hvac.listAcDatasets()
    expect(call()[0]).toBe('/ac-datasets')
  })

  /** 验证数据集目录响应解包结果。 */
  it('剥掉 items 外壳，调用方直接拿数组', async () => {
    const dataset = {
      key: 'raw_minute',
      name: '原始数据',
      description: '逐分钟记录',
      metrics: [],
    }
    requestMock.mockResolvedValue({ items: [dataset] })
    await expect(hvac.listAcDatasets()).resolves.toEqual([dataset])
  })

  /** 验证数据源对象查询路径。 */
  it('可绑定对象按数据集问，数据集在路径上', async () => {
    await hvac.listAcSourceObjects('raw_minute')
    expect(call()[0]).toBe('/ac-datasets/raw_minute/source-objects')
  })

  /** 验证数据源对象列表响应解包与空标题保留。 */
  it('可绑定对象同样剥掉 items 外壳，caption 可以是 null', async () => {
    const object = { name: 'KTStartData_K01', caption: null, row_count_hint: 1 }
    requestMock.mockResolvedValue({ items: [object] })
    await expect(hvac.listAcSourceObjects('raw_minute')).resolves.toEqual([
      object,
    ])
  })
})

/** 数据源绑定接口测试。 */
describe('数据源绑定', () => {
  /** 验证数据源绑定列表路径。 */
  it('列表挂在空调下', async () => {
    await hvac.listAcDataBindings('a1')
    expect(call()[0]).toBe('/ac-units/a1/data-bindings')
  })

  /** 验证数据源绑定列表响应解包。 */
  it('列表同样剥掉 items 外壳', async () => {
    requestMock.mockResolvedValue({ items: [] })
    await expect(hvac.listAcDataBindings('a1')).resolves.toEqual([])
  })

  /** 验证设置数据源绑定请求契约。 */
  it('设绑定用 PUT，数据集在路径上、只送对象名', async () => {
    await hvac.putAcDataBinding('a1', 'raw_minute', 'KTStartData_K01')
    const [path, options] = call()
    expect(path).toBe('/ac-units/a1/data-bindings/raw_minute')
    expect(options.method).toBe('PUT')
    expect(options.body).toEqual({ source_object: 'KTStartData_K01' })
  })

  /** 验证解除数据源绑定请求契约。 */
  it('解绑用 DELETE，路径与设绑定同形', async () => {
    await hvac.deleteAcDataBinding('a1', 'raw_minute')
    const [path, options] = call()
    expect(path).toBe('/ac-units/a1/data-bindings/raw_minute')
    expect(options.method).toBe('DELETE')
  })

  /** 验证解绑调用无响应体请求入口。 */
  it('解绑走 request——它返回 204，走 requestData 会抛「服务端未返回数据」', async () => {
    await hvac.deleteAcDataBinding('a1', 'raw_minute')
    expect(vi.mocked(client.requestData)).not.toHaveBeenCalled()
    expect(vi.mocked(client.request)).toHaveBeenCalledTimes(1)
  })
})

/** 原始数据查询接口测试。 */
describe('原始数据', () => {
  /** 验证原始采样数据的区间查询参数。 */
  it('表格按区间取，区间两端都必须给', async () => {
    await hvac.listRawSamples('a1', { from: FROM, to: TO })
    const [path, options] = call()
    expect(path).toBe('/ac-units/a1/raw-samples')
    expect(options.query).toEqual({ from: FROM, to: TO })
  })

  /** 验证原始采样数据的游标分页透传。 */
  it('翻页把上一页的 next 原样当 after 带回去，不做任何解析', async () => {
    await hvac.listRawSamples('a1', {
      from: FROM,
      to: TO,
      after: 'eyJ0cyI6ICIyMDI2In0=',
      limit: 200,
    })
    expect(call()[1].query).toEqual({
      from: FROM,
      to: TO,
      after: 'eyJ0cyI6ICIyMDI2In0=',
      limit: 200,
    })
  })

  /** 验证曲线查询的指标列表序列化。 */
  it('折线的 metrics 是逗号分隔的一个参数，不是重复的同名参数', async () => {
    await hvac.getRawSeries('a1', {
      from: FROM,
      to: TO,
      metrics: ['workshop_temp_avg', 'workshop_humidity_avg'],
      max_points: 500,
    })
    const [path, options] = call()
    expect(path).toBe('/ac-units/a1/raw-series')
    expect(options.query).toEqual({
      from: FROM,
      to: TO,
      metrics: 'workshop_temp_avg,workshop_humidity_avg',
      max_points: 500,
    })
  })

  /** 验证空指标列表仍按空字符串发送。 */
  it('一个指标都没勾时 metrics 是空串，交给后端拒绝而不是本地静默不发', async () => {
    await hvac.getRawSeries('a1', { from: FROM, to: TO, metrics: [] })
    expect(call()[1].query).toEqual({ from: FROM, to: TO, metrics: '' })
  })
})

/** 开机事件与批次接口测试。 */
describe('开机事件', () => {
  /** 验证房间级开机事件列表路径。 */
  it('事件列表挂在房间下，不是空调下——开机是房间级的', async () => {
    await hvac.listStartupEpisodes('r1')
    expect(call()[0]).toBe('/rooms/r1/startup-episodes')
  })

  /** 验证开机事件列表筛选与游标透传。 */
  it('按结果与运行组合过滤，游标原样带回', async () => {
    await hvac.listStartupEpisodes('r1', {
      outcome: 'usable',
      running_set: 'K01,K02',
      after: 'CURSOR-1',
      limit: 200,
    })
    expect(call()[1].query).toEqual({
      outcome: 'usable',
      running_set: 'K01,K02',
      after: 'CURSOR-1',
      limit: 200,
    })
  })

  /** 验证开机批次查询请求契约。 */
  it('批次、覆盖度与指纹一次取回，不用凑三条请求', async () => {
    await hvac.getStartupBatches('r1')
    const [path, options] = call()
    expect(path).toBe('/rooms/r1/startup-batches')
    expect(options.method).toBeUndefined()
  })

  /** 验证忽略源时间范围及取消信号的批次查询。 */
  it('只读已算批次时跳过 EMS 时间范围并支持取消', async () => {
    const { signal } = new AbortController()
    await hvac.getStartupBatches('r1', { includeSourceRange: false, signal })
    const [path, options] = call()
    expect(path).toBe('/rooms/r1/startup-batches')
    expect(options.query).toEqual({ include_source_range: false })
    expect(options.signal).toBe(signal)
  })

  /** 验证开机批次重算请求契约。 */
  it('触发重算是动作端点，POST 带时间窗', async () => {
    await hvac.rebuildStartupBatches('r1', {
      window_start: FROM,
      window_end: TO,
    })
    const [path, options] = call()
    expect(path).toBe('/rooms/r1/startup-batches:rebuild')
    expect(options.method).toBe('POST')
    expect(options.body).toEqual({ window_start: FROM, window_end: TO })
  })

  /** 验证设置开机排除时的路径编码与载荷。 */
  it('起始时刻进路径要转义——里面的冒号不转义会把路径切断', async () => {
    await hvac.putStartupExclusion('r1', FROM, '现场检修')
    const [path, options] = call()
    expect(path).toBe(
      `/rooms/r1/startup-exclusions/${encodeURIComponent(FROM)}`,
    )
    expect(path).not.toContain(':')
    expect(options.method).toBe('PUT')
    expect(options.body).toEqual({ reason: '现场检修' })
  })

  /** 验证撤销开机排除调用无响应体请求入口。 */
  it('撤销排除走 request——它返回 204，走 requestData 会抛「服务端未返回数据」', async () => {
    await hvac.deleteStartupExclusion('r1', FROM)
    expect(call()[1].method).toBe('DELETE')
    expect(vi.mocked(client.requestData)).not.toHaveBeenCalled()
    expect(vi.mocked(client.request)).toHaveBeenCalledTimes(1)
  })
})

/** 关机事件接口测试。 */
describe('关机事件', () => {
  it('关机事件列表与批次挂在房间下，支持游标与排除/重算/补全', async () => {
    await hvac.listShutdownEpisodes('r1', {
      outcome: 'usable',
      running_set: 'K01,K02',
      after: 'CURSOR-2',
      limit: 50,
    })
    expect(call()[0]).toBe('/rooms/r1/shutdown-episodes')
    expect(call()[1].query).toEqual({
      outcome: 'usable',
      running_set: 'K01,K02',
      after: 'CURSOR-2',
      limit: 50,
    })

    await hvac.getShutdownBatches('r1', { includeSourceRange: false })
    expect(call()[0]).toBe('/rooms/r1/shutdown-batches')
    expect(call()[1].query).toEqual({ include_source_range: false })

    await hvac.rebuildShutdownBatches('r1', {
      window_start: FROM,
      window_end: TO,
    })
    expect(call()[0]).toBe('/rooms/r1/shutdown-batches:rebuild')
    expect(call()[1].method).toBe('POST')

    await hvac.putShutdownExclusion('r1', FROM, '计划检修')
    expect(call()[0]).toBe(
      `/rooms/r1/shutdown-exclusions/${encodeURIComponent(FROM)}`,
    )
    expect(call()[1].method).toBe('PUT')
    expect(call()[1].body).toEqual({ reason: '计划检修' })

    await hvac.getShutdownPredictionSummary('r1', {
      prediction_source: 'recorded',
    })
    expect(call()[0]).toBe('/rooms/r1/shutdown-prediction-summary')
    expect(call()[1].query).toEqual({ prediction_source: 'recorded' })

    await hvac.listShutdownPredictionBackfills('r1')
    expect(call()[0]).toBe('/rooms/r1/shutdown-prediction-backfills')

    await hvac.backfillShutdownPredictions('r1', {
      should_recompute_backfilled: true,
    })
    expect(call()[0]).toBe('/rooms/r1/shutdown-predictions:backfill')
    expect(call()[1].method).toBe('POST')
    expect(call()[1].body).toEqual({ should_recompute_backfilled: true })
  })

  it('撤销关机排除走 request（204 无响应体）', async () => {
    await hvac.deleteShutdownExclusion('r1', FROM)
    expect(call()[0]).toBe(
      `/rooms/r1/shutdown-exclusions/${encodeURIComponent(FROM)}`,
    )
    expect(call()[1].method).toBe('DELETE')
    expect(vi.mocked(client.requestData)).not.toHaveBeenCalled()
    expect(vi.mocked(client.request)).toHaveBeenCalledTimes(1)
  })
})

/** 达标时长模型接口测试。 */
describe('达标时长模型面', () => {
  /** 验证按房间筛选的模型列表请求。 */
  it('列表带 platform 前缀，房间过滤走 query', async () => {
    await hvac.listAcModels('r1')
    expect(call()[0]).toBe('/ac-models')
    expect(call()[1].baseUrl).toBe(PLATFORM_BASE_URL)
    expect(call()[1].query).toEqual({ room_id: 'r1' })
  })

  /** 验证全量模型列表不附带查询参数。 */
  it('不带房间时没有 query，全量列表', async () => {
    await hvac.listAcModels()
    expect(call()[1].query).toBeUndefined()
  })

  /** 验证创建模型请求的幂等键与载荷。 */
  it('建模是 POST /ac-models，载荷原样带过去', async () => {
    await hvac.createAcModel(
      {
        room_id: 'r1',
        name: '早班',
        serving_sets: [['K11']],
        half_life_days: 90,
      },
      'same-room-operation',
    )
    const [url, options] = call()
    expect(url).toBe('/ac-models')
    expect(options.method).toBe('POST')
    expect(options.headers).toMatchObject({
      'Idempotency-Key': 'same-room-operation',
    })
    expect(options.body).toEqual({
      room_id: 'r1',
      name: '早班',
      serving_sets: [['K11']],
      half_life_days: 90,
    })
  })

  /** 验证模型重训动作请求契约。 */
  it('重训是动作端点 POST :retrain', async () => {
    await hvac.retrainAcModel('m1')
    expect(call()[0]).toBe('/ac-models/m1:retrain')
    expect(call()[1].method).toBe('POST')
  })

  /** 验证删除模型请求契约。 */
  it('删除返回 204，走 request 而不是 requestData', async () => {
    await hvac.deleteAcModel('m1')
    const [url, options] = call()
    expect(url).toBe('/ac-models/m1')
    expect(options.method).toBe('DELETE')
  })

  /** 验证模型预测对比分页查询。 */
  it('逐条对比按组合过滤，页码分页', async () => {
    await hvac.listModelPredictions('m1', {
      running_set: 'K11,K12',
      page: 3,
      size: 50,
    })
    expect(call()[0]).toBe('/ac-models/m1/predictions')
    expect(call()[1].query).toEqual({
      running_set: 'K11,K12',
      page: 3,
      size: 50,
    })
  })

  /** 验证模型推荐动作请求契约。 */
  it('推荐是动作端点 POST :recommend', async () => {
    await hvac.recommendWithAcModel('m1', {
      readings: { K11: { workshop_temp_avg: 30 } },
      idle_minutes: 390,
    })
    expect(call()[0]).toBe('/ac-models/m1:recommend')
    expect(call()[1].method).toBe('POST')
    expect(call()[1].baseUrl).toBe(PLATFORM_BASE_URL)
  })
})

/** 逐台季节达标配置接口测试。 */
describe('逐台季节达标配置', () => {
  const limits = [
    { metric: 'workshop_temp_avg', lower_limit: '20', upper_limit: '24' },
    { metric: 'workshop_humidity_avg', lower_limit: '45', upper_limit: '55' },
  ]
  const body = {
    winter_period: { start: '11-15', end: '03-15' },
    non_winter: limits,
    winter: limits,
  }
  const saved = {
    ...body,
    effective_at: FROM,
    effective_season: 'non_winter',
    timezone: 'Asia/Shanghai',
  }

  /** 验证读取季节达标配置响应与请求。 */
  it('读取整套季节配置并保留服务端判定的业务时间', async () => {
    requestMock.mockResolvedValue(saved)
    expect(await hvac.getAcCompliancePolicy('a1')).toEqual(saved)
    const [path, options] = call()
    expect(path).toBe('/ac-units/a1/compliance-policies')
    expect(options.baseUrl).toBe(PLATFORM_BASE_URL)
    expect(options.method).toBeUndefined()
  })

  /** 验证保存两季范围与冬季日期请求。 */
  it('两季范围与冬季日期放在同一个 PUT 中提交', async () => {
    requestMock.mockResolvedValue(saved)
    await hvac.putAcCompliancePolicy('a1', body)
    const [path, options] = call()
    expect(path).toBe('/ac-units/a1/compliance-policies')
    expect(options).toMatchObject({
      method: 'PUT',
      baseUrl: PLATFORM_BASE_URL,
      body,
    })
  })
})

/** 房间预测配置接口测试。 */
describe('房间预测配置接口', () => {
  /** 验证更新正式服务组合请求。 */
  it('仅更新正式服务组合', async () => {
    await hvac.saveServingSets('m1', [['K01'], ['K01', 'K02']])
    expect(call()).toEqual([
      '/ac-models/m1',
      {
        baseUrl: PLATFORM_BASE_URL,
        method: 'PATCH',
        body: { serving_sets: [['K01'], ['K01', 'K02']] },
      },
    ])
  })

  /** 验证工作流绑定与候选读取及取消信号透传。 */
  it('按模型读取绑定和候选并透传取消信号', async () => {
    const { signal } = new AbortController()
    await hvac.listAcWorkflowBindings('m1', signal)
    expect(call()).toEqual([
      '/ac-models/m1/workflow-bindings',
      { baseUrl: PLATFORM_BASE_URL, signal },
    ])
    await hvac.listAcWorkflowCandidates('m1', signal)
    expect(call()).toEqual([
      '/ac-models/m1/workflow-candidates',
      { baseUrl: PLATFORM_BASE_URL, signal },
    ])
  })

  /** 验证整体保存工作流绑定请求。 */
  it('整体保存机组与组合的固定工作流版本', async () => {
    const body = {
      bindings: [
        {
          kind: 'hvac_startup' as const,
          serial: 'K01',
          model_version_id: 'v1',
        },
        {
          kind: 'hvac_startup' as const,
          running_set: ['K01', 'K02'],
          model_version_id: 'v2',
        },
      ],
    }
    await hvac.saveAcWorkflowBindings('m1', body)
    expect(call()).toEqual([
      '/ac-models/m1/workflow-bindings',
      { baseUrl: PLATFORM_BASE_URL, method: 'PUT', body },
    ])
  })

  /** 验证单台空调、实时读数、采用版本、训练计划、停机预测与发布请求。 */
  it('单台空调、实时读数、采用版本、训练计划、停机预测与下发发布均走 platform 前缀', async () => {
    const { signal } = new AbortController()
    await hvac.getAcUnit('a/1', signal)
    expect(call()).toEqual([
      '/ac-units/a%2F1',
      { baseUrl: PLATFORM_BASE_URL, signal },
    ])

    await hvac.getRoomLiveReadings('r1')
    expect(call()[0]).toBe('/rooms/r1/live-readings')

    await hvac.adoptAcVersion('m1', 'v1', 'idem-adopt')
    expect(call()).toEqual([
      '/ac-models/m1:adopt-version',
      {
        baseUrl: PLATFORM_BASE_URL,
        method: 'POST',
        body: { version_id: 'v1' },
        headers: { 'Idempotency-Key': 'idem-adopt' },
      },
    ])

    await hvac.getAcModel('m1')
    expect(call()[0]).toBe('/ac-models/m1')

    await hvac.getAcTrainingSchedule('m1', signal)
    expect(call()).toEqual([
      '/ac-models/m1/training-schedule',
      { baseUrl: PLATFORM_BASE_URL, signal },
    ])
    await hvac.getAcTrainingSchedule('m1')
    expect(call()[1]).toEqual({ baseUrl: PLATFORM_BASE_URL })

    await hvac.saveAcTrainingSchedule('m1', {
      is_enabled: true,
      interval_minutes: 60,
      expected_revision: 1,
    })
    expect(call()[1]).toMatchObject({ method: 'PUT' })

    await hvac.predictShutdownLoss(
      'm1',
      { readings: {}, running_set: ['K01'] },
      signal,
    )
    expect(call()[0]).toBe('/ac-models/m1:predict-shutdown-loss')

    await hvac.getModelPublication('m1')
    expect(call()).toEqual([
      '/ac-models/m1/publication',
      { baseUrl: PLATFORM_BASE_URL },
    ])
    await hvac.getModelPublication('m1', signal)
    expect(call()[1]).toEqual({ baseUrl: PLATFORM_BASE_URL, signal })

    await hvac.putModelPublication('m1', {
      opcua_instance_id: 'inst-1',
      is_enabled: true,
      set_bindings: [],
    })
    expect(call()[1]).toMatchObject({ method: 'PUT' })

    await hvac.deleteModelPublication('m1')
    expect(call()[1]).toMatchObject({ method: 'DELETE' })

    await hvac.publishModelNow('m1', 'idem-pub')
    expect(call()).toEqual([
      '/ac-models/m1/publication:publish',
      {
        baseUrl: PLATFORM_BASE_URL,
        method: 'POST',
        headers: { 'Idempotency-Key': 'idem-pub' },
      },
    ])
  })
})
