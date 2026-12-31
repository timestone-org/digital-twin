/** @fileoverview OPC UA 实例端口池查询与可用端口选项管理。 */
import { computed, ref, type ComputedRef, type Ref } from 'vue'
import type { DtSelectOption, OpcuaPortPool } from '@dt/contracts'

import * as opcua from '@/api/opcua'
import { describeError } from '@/composables/useAsyncList'

/** 端口池状态与加载接口。 */
export interface PortPool {
  /** 端口池信息；未加载时为 null。 */
  current: Ref<OpcuaPortPool | null>
  /** 可选端口选项列表。 */
  options: ComputedRef<DtSelectOption[]>
  /** 是否存在可选端口。 */
  canPick: ComputedRef<boolean>
  /** 加载失败原因；成功时为 null。 */
  error: Ref<string | null>
  /** 加载端口池并设置默认选中端口。 */
  load: (
    port: Ref<string>,
    onSeed?: (defaultPort: string) => void,
  ) => Promise<void>
}

/** 提供 OPC UA 端口池查询与默认端口回填能力。 */
export function usePortPool(): PortPool {
  const pool = ref<OpcuaPortPool | null>(null)
  const error = ref<string | null>(null)

  const options = computed<DtSelectOption[]>(() =>
    (pool.value?.free_ports ?? []).map((value) => ({
      value: String(value),
      label: String(value),
    })),
  )

  /**
   * 拉取端口池并填入默认可用端口。
   * @param port 绑定端口值
   * @param onSeed 决定默认端口回填方式的可选回调
   */
  async function load(
    port: Ref<string>,
    onSeed?: (defaultPort: string) => void,
  ): Promise<void> {
    try {
      pool.value = await opcua.getPortPool()
      error.value = null
      const defaultPort = pool.value.free_ports[0]?.toString() ?? ''
      if (onSeed !== undefined) onSeed(defaultPort)
      else port.value = defaultPort
    } catch (caught) {
      pool.value = null
      error.value = describeError(caught)
    }
  }

  return {
    current: pool,
    options,
    canPick: computed(() => options.value.length > 0),
    error,
    load,
  }
}
