/**
 * @fileoverview 为编辑器接入大屏实时点位订阅与序列查询数据源，随当前大屏切换更新订阅范围。
 */
import type { DashboardNodeView, DashboardPayload } from '@dt/contracts'
import { onScopeDispose, watch, type Ref } from 'vue'
import {
  createRenderedSeries,
  type ReadRenderedSeries,
} from '@/runtime/renderedSeries'

import { fetchPointHistory } from '@/api/pointHistories'
import {
  installDashboardDataSources,
  installDashboardSeries,
} from '@/bootstrap/dashboard'
import {
  useDashboardValues,
  type DashboardValues,
} from '@/composables/useDashboardValues'
import { useRealtimeChannel } from '@/composables/useRealtimeChannel'
import { createDatasetSubscribe } from '@/runtime/datasetStream'
import { dashboardTopic } from '@/runtime/pointFrames'
import { createPointSubscribe } from '@/runtime/pointStream'
import { fetchDatasetSeries } from '@/runtime/seriesReader'

/**
 * 为编辑器绑定实时点位与序列数据源并返回读数接口。
 * @param dashboard 当前大屏载荷引用
 * @param nodes 获取当前节点列表的函数
 */
export function useEditorDataSources(
  dashboard: Ref<DashboardPayload | null>,
  nodes: () => readonly DashboardNodeView[],
): DashboardValues & { readSeries: ReadRenderedSeries } {
  const channel = useRealtimeChannel()
  /** 解析当前编辑大屏对应的实时主题。 */
  const currentTopic = () => {
    const current = dashboard.value
    return current === null ? null : dashboardTopic(current.id)
  }
  const subscribe = createPointSubscribe(channel, currentTopic)
  const subscribeDataset = createDatasetSubscribe(channel, currentTopic)
  installDashboardDataSources({
    subscribe,
    fetchHistory: fetchPointHistory,
    fetchDatasetSeries,
  })
  const values = useDashboardValues(nodes, () => dashboard.value?.id ?? '', {
    subscribe,
    subscribeDataset,
    currentConnection: () => channel.connectionState?.value,
  })
  const rendered = createRenderedSeries()
  watch(() => dashboard.value?.id, rendered.clear)
  onScopeDispose(rendered.clear)
  installDashboardSeries({
    readPoint: values.read,
    readBinding: values.readBinding,
    observeSeries: rendered.observe,
  })
  return { ...values, readSeries: rendered.read }
}
