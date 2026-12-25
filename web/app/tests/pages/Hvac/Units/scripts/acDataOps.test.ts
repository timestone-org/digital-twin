/**
 * @fileoverview 空调数据绑定写操作在切换目标空调时的竞态隔离测试。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { computed, ref } from 'vue'
import type { AcDataBinding } from '@dt/contracts'

import * as hvac from '@/api/hvac'
import { useRacedFetch } from '@/composables/useRacedFetch'
import {
  load,
  removeBinding,
  saveBinding,
  type ConfigState,
} from '@/pages/Hvac/Units/scripts/acDataOps'
import { emptyWinter } from '@/pages/Hvac/Units/scripts/seasonalLimitForm'

const STAMP = '2026-01-01T00:00:00.000Z' // 测试固定时间戳

/**
 * 构造测试用的空调数据绑定记录。
 * @param source 数据源对象名称
 */
function binding(source: string): AcDataBinding {
  return {
    dataset: 'raw_minute',
    source_object: source,
    created_at: STAMP,
    updated_at: STAMP,
  }
}

/**
 * 构造测试用的空调配置共享状态。
 * @param unit 当前空调标识持有对象
 */
function state(unit: { id: string }): ConfigState {
  return {
    acUnitId: () => unit.id,
    datasets: ref([]),
    datasetKey: ref('raw_minute'),
    bindings: ref<AcDataBinding[]>([]),
    sourceObject: ref('VIEW_A'),
    rows: ref([]),
    winter: ref(emptyWinter()),
    effectiveSeason: ref(''),
    loadedUnitId: ref(unit.id),
    loading: ref(false),
    busy: ref(false),
    failure: ref<string | null>(null),
    snapshot: useRacedFetch(),
    objects: {
      items: ref([]),
      options: computed(() => []),
      loading: ref(false),
      error: ref<string | null>(null),
      load: () => Promise.resolve(),
    },
  }
}

/** 创建可手动控制的异步结果句柄。 */
function deferred<T>() {
  /** 占位的异步结算回调。 */
  let resolve: (value: T) => void = () => undefined
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

afterEach(() => {
  vi.restoreAllMocks()
})

/** 写操作跨空调切换的隔离测试。 */
describe('写操作跨空调', () => {
  /** 验证保存绑定期间切换空调后旧响应不写入新空调状态。 */
  it('⚠ 保存绑定在飞时换了空调，回执不写进新那台', async () => {
    const pending = deferred<AcDataBinding>()
    const put = vi
      .spyOn(hvac, 'putAcDataBinding')
      .mockReturnValue(pending.promise)
    const unit = { id: 'A' }
    const config = state(unit)
    const saving = saveBinding(config)
    unit.id = 'B'
    config.bindings.value = [binding('VIEW_B')]
    pending.resolve(binding('VIEW_A'))
    await saving
    expect(put).toHaveBeenCalledWith('A', 'raw_minute', 'VIEW_A')
    expect(config.bindings.value).toEqual([binding('VIEW_B')])
  })

  /** 验证解除绑定期间切换空调后不清空新空调绑定。 */
  it('⚠ 解除绑定在飞时换了空调，不清新那台的绑定', async () => {
    const pending = deferred<undefined>()
    vi.spyOn(hvac, 'deleteAcDataBinding').mockReturnValue(pending.promise)
    const unit = { id: 'A' }
    const config = state(unit)
    const removing = removeBinding(config)
    unit.id = 'B'
    config.bindings.value = [binding('VIEW_B')]
    config.sourceObject.value = 'VIEW_B'
    pending.resolve(undefined)
    await removing
    expect(config.bindings.value).toEqual([binding('VIEW_B')])
    expect(config.sourceObject.value).toBe('VIEW_B')
  })

  /** 验证当前空调未加载完成时保存与解除绑定立即返回 false 且不发起写请求。 */
  it('目标空调尚未完成加载时拒绝保存或解除残留绑定', async () => {
    const put = vi
      .spyOn(hvac, 'putAcDataBinding')
      .mockResolvedValue(binding('VIEW_A'))
    const del = vi
      .spyOn(hvac, 'deleteAcDataBinding')
      .mockResolvedValue(undefined)
    const unit = { id: 'B' }
    const config = state(unit)
    config.loadedUnitId.value = 'A'
    config.bindings.value = [binding('VIEW_A')]
    config.sourceObject.value = 'VIEW_A'

    expect(await saveBinding(config)).toBe(false)
    expect(await removeBinding(config)).toBe(false)
    expect(put).not.toHaveBeenCalled()
    expect(del).not.toHaveBeenCalled()
  })

  /** 验证加载失败或被新请求取代时清空旧绑定且不加载外部对象列表。 */
  it('加载失败或被后续加载取代时清空旧绑定并跳过外部对象清单查询', async () => {
    const loadObjects = vi.fn(() => Promise.resolve())
    vi.spyOn(hvac, 'listAcDatasets').mockResolvedValue([])
    vi.spyOn(hvac, 'listAcDataBindings').mockRejectedValueOnce(
      new Error('读取失败'),
    )
    vi.spyOn(hvac, 'getAcCompliancePolicy').mockResolvedValue({
      non_winter: [],
      winter: [],
      winter_period: null,
      effective_season: 'non_winter',
      effective_at: STAMP,
      timezone: 'Asia/Shanghai',
    })
    const unit = { id: 'B' }
    const config = state(unit)
    config.bindings.value = [binding('VIEW_A')]
    config.sourceObject.value = 'VIEW_A'
    config.objects.load = loadObjects

    await load(config)
    expect(config.bindings.value).toEqual([])
    expect(config.sourceObject.value).toBe('')
    expect(loadObjects).not.toHaveBeenCalled()

    const slowBindings = deferred<AcDataBinding[]>()
    vi.spyOn(hvac, 'listAcDataBindings')
      .mockReturnValueOnce(slowBindings.promise)
      .mockResolvedValueOnce([binding('VIEW_C')])
    const firstLoad = load(config)
    unit.id = 'C'
    await load(config)
    expect(loadObjects).toHaveBeenCalledTimes(1)
    slowBindings.resolve([binding('VIEW_B')])
    await firstLoad
    expect(loadObjects).toHaveBeenCalledTimes(1)
  })
})
