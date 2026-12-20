/**
 * @fileoverview 台账运行开关 composable 的竞态、中止与重读失败语义。
 */
import { defineComponent } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type { RuntimeParamItem } from '@dt/contracts'

import * as runtimeApi from '@/api/runtimeParams'
import {
  useDatasetSwitches,
  type DatasetSwitches,
} from '@/pages/Dataset/Tables/scripts/useDatasetSwitches'

/**
 * 构造采集与清理总开关参数列表。
 * @param collect 采集总开关值
 * @param retention 清理总开关值
 */
function switches(collect: boolean, retention = false): RuntimeParamItem[] {
  const base = {
    section: 'dataset' as const,
    envName: '',
    writeCode: 'dataset:manage',
    label: '',
    hint: '',
    kind: 'switch' as const,
    unit: '',
    step: 1,
    minimum: 0,
    maximum: 1,
    tier: 'instant' as const,
    danger: null,
    defaultValue: false,
    overridden: false,
    updatedBy: null,
    updatedAt: null,
    previousValue: null,
  }
  return [
    { ...base, key: 'dataset_enabled', value: collect },
    { ...base, key: 'dataset_retention_enabled', value: retention },
  ]
}

/** 挂载运行开关测试宿主并返回状态与卸载方法。 */
function mountHost(): { switches: DatasetSwitches; unmount: () => void } {
  let exposed: DatasetSwitches | undefined
  const Host = defineComponent({
    /** 初始化运行开关状态并返回空渲染结果。 */
    setup() {
      exposed = useDatasetSwitches()
      return () => null
    },
  })
  const wrapper = mount(Host)
  if (!exposed) throw new Error('useDatasetSwitches 未初始化')
  return { switches: exposed, unmount: () => wrapper.unmount() }
}

enableAutoUnmount(afterEach)

afterEach(() => {
  vi.restoreAllMocks()
})

/** 验证运行开关状态在重读失败与请求并发时的行为契约。 */
describe('useDatasetSwitches', () => {
  /** 验证重新读取失败后清空旧开关值并记录错误。 */
  it('曾读取成功但重新读取失败后清空旧值，不能继续显示旧关闭状态', async () => {
    const listSpy = vi
      .spyOn(runtimeApi, 'listRuntimeParams')
      .mockResolvedValueOnce(switches(false, false))
      .mockRejectedValueOnce(new Error('重新读取失败'))
    const { switches: state } = mountHost()

    await state.load()
    expect(state.collectEnabled.value).toBe(false)

    await state.load()
    expect(listSpy).toHaveBeenCalledTimes(2)
    expect(state.collectEnabled.value).toBeNull()
    expect(state.retentionEnabled.value).toBeNull()
    expect(state.error.value).toBe('重新读取失败')
  })

  /** 验证发起新请求时中止旧请求且忽略过期响应结果。 */
  it('重新读取时中止前一次在途请求，迟到旧结果不覆盖最新开关', async () => {
    let resolveSlow: ((rows: RuntimeParamItem[]) => void) | undefined
    const pending = new Promise<RuntimeParamItem[]>((resolve) => {
      resolveSlow = resolve
    })
    const listSpy = vi
      .spyOn(runtimeApi, 'listRuntimeParams')
      .mockReturnValueOnce(pending)
      .mockResolvedValueOnce(switches(true, true))
    const { switches: state } = mountHost()

    void state.load()
    const firstSignal = listSpy.mock.calls[0]?.[1]
    expect(firstSignal?.aborted).toBe(false)

    await state.load()
    expect(firstSignal?.aborted).toBe(true)
    expect(state.collectEnabled.value).toBe(true)
    expect(state.retentionEnabled.value).toBe(true)

    resolveSlow?.(switches(false, false))
    await flushPromises()
    expect(state.collectEnabled.value).toBe(true)
    expect(state.isLoading.value).toBe(false)
  })
})
