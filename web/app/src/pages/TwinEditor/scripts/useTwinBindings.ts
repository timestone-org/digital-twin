/** @fileoverview 管理孪生编辑器的绑定操作、点位选择弹窗及实时读数接入。 */
import type { BindingPayload, CollectPoint } from '@dt/contracts'
import type { BindingValueReader } from '@dt/runtime'
import type { TwinSceneValues } from '@dt/twin-config'
import {
  TWIN_VIEW_BINDINGS,
  twinBindingRows,
  type TwinConfig,
} from '@dt/twin-config'
import { computed, ref, type ComputedRef, type Ref } from 'vue'

import { expandSubSlotRows } from '@/features/dashboard/bindingSlots'
import { createBinding } from '@/features/dashboard/editorDoc'
import type { ReadPointSample } from '@/runtime/bindingReader'

import { twinPickLabel } from './pickLabel'
import { createTwinBindingActions } from './twinBindingActions'
import type { TwinDoc } from './twinDoc'
import { useTwinLiveValues } from './useTwinLiveValues'

/** 孪生编辑器的绑定管理与实时读数接口。 */
export interface TwinBindings {
  /** 当前绑定草稿列表。 */
  bindings: ComputedRef<readonly BindingPayload[]>
  write: (binding: BindingPayload) => void
  writeMany: (list: readonly BindingPayload[]) => void
  bind: (fieldKey: string) => void
  drop: (fieldKey: string) => void
  removeRow: (slotKey: string, rowIndex: number) => void
  /** 当前正在选择点位的槽位键；未打开弹窗时为 null。 */
  pickingFieldKey: Ref<string | null>
  /** 当前挑点槽位的展示名称；未打开弹窗时为 null。 */
  pickingLabel: ComputedRef<string | null>
  /** 应用选中的采集点位。 */
  pickPoint: (point: CollectPoint) => void
  /** 响应挑点弹窗开关变化。 */
  closePicker: (isOpen: boolean) => void
  /** 供编辑视口使用的实时场景值；配置未就绪时为 undefined。 */
  liveValues: ComputedRef<TwinSceneValues | undefined>
  /** 获取绑定求值读取器。 */
  readBinding: () => BindingValueReader
  datasetWarning: ComputedRef<string>
  /** 读取指定点位的当前采样快照。 */
  readSample: ReadPointSample
}

/**
 * 将挑中的点位写入对应绑定槽位；目标行不存在时忽略。
 * @param doc 孪生文档态
 * @param nodeId 所属节点 id
 * @param fieldKey 绑定字段键
 * @param pointKey 选中点位的唯一键
 */
function applyPickedTwinPoint(
  doc: TwinDoc | null,
  nodeId: string,
  fieldKey: string,
  pointKey: string,
): void {
  if (doc === null) return
  const current = doc.bindings.value.find((item) => item.fieldKey === fieldKey)
  if (
    current === undefined &&
    !expandSubSlotRows(
      twinBindingRows(doc.config.value),
      TWIN_VIEW_BINDINGS,
    ).some((row) => row.fieldKey === fieldKey)
  )
    return
  const actions = createTwinBindingActions(doc, () => nodeId)
  if (
    current === undefined ||
    (current.sourceKind !== 'opcua' && current.sourceKind !== 'archive')
  ) {
    actions.write({
      ...(current ?? createBinding(nodeId, fieldKey)),
      sourceKind: 'opcua',
      nodeKey: pointKey,
      staticValueJson: null,
      computeJson: null,
      detailJson: null,
    })
    return
  }
  actions.applyPickedPoint(fieldKey, pointKey)
}

/**
 * 创建孪生编辑器绑定状态与实时读数接口。
 * @param doc 获取孪生文档态
 * @param dashboardId 获取大屏 id
 * @param nodeId 获取节点 id
 * @param config 获取归一化孪生配置
 */
export function useTwinBindings(
  doc: () => TwinDoc | null,
  dashboardId: () => string,
  nodeId: () => string,
  config: () => TwinConfig | null,
): TwinBindings {
  const bindings = computed<readonly BindingPayload[]>(
    () => doc()?.bindings.value ?? [],
  )

  const actions = computed(() => {
    const current = doc()
    return current === null ? null : createTwinBindingActions(current, nodeId)
  })

  const pickingFieldKey = ref<string | null>(null)

  const live = useTwinLiveValues(dashboardId, config, () => bindings.value)

  return {
    bindings,
    write: (binding) => actions.value?.write(binding),
    writeMany: (list) => actions.value?.writeMany(list),
    bind: (fieldKey) => actions.value?.bind(fieldKey),
    drop: (fieldKey) => actions.value?.drop(fieldKey),
    removeRow: (slotKey, rowIndex) =>
      actions.value?.removeRow(slotKey, rowIndex),
    pickingFieldKey,
    pickingLabel: computed(() => {
      const fieldKey = pickingFieldKey.value
      const current = config()
      if (fieldKey === null) return null
      return current === null ? fieldKey : twinPickLabel(current, fieldKey)
    }),
    pickPoint: (point) => {
      const fieldKey = pickingFieldKey.value
      pickingFieldKey.value = null
      if (fieldKey === null) return
      applyPickedTwinPoint(doc(), nodeId(), fieldKey, point.node_key)
    },
    closePicker: (isOpen) => {
      if (!isOpen) pickingFieldKey.value = null
    },
    liveValues: live.scene,
    readBinding: live.readBinding,
    datasetWarning: computed(() =>
      datasetWarningOf(bindings.value, live.readBinding()),
    ),
    readSample: live.read,
  }
}

/**
 * 检查台账绑定是否存在异常并返回首个告警文案。
 * @param bindings 当前绑定列表
 * @param read 绑定求值读取器
 */
function datasetWarningOf(
  bindings: readonly BindingPayload[],
  read: BindingValueReader,
): string {
  for (const item of bindings) {
    if (item.sourceKind !== 'dataset') continue
    const slot = read(item, {})
    if (slot.state === 'error') return slot.message
  }
  return ''
}
