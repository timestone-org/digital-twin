/**
 * @fileoverview 孪生编辑器的绑定这一路：绑定表、绑定页的动作、挑点弹窗的开关，
 * 以及喂进视口的实时读数。
 *
 * ⚠ 挑到的点位落库的是 `node_key`（点位在设备上的身份）不是 `code`：写成 code 的
 * 表现是标签上有点位名、推送方却永远匹配不到这个键，读数一直是占位符。
 */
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

export interface TwinBindings {
  /** 当前这一份绑定，含还没保存的草稿。 */
  bindings: ComputedRef<readonly BindingPayload[]>
  write: (binding: BindingPayload) => void
  writeMany: (list: readonly BindingPayload[]) => void
  bind: (fieldKey: string) => void
  drop: (fieldKey: string) => void
  removeRow: (slotKey: string, rowIndex: number) => void
  /** 正在给哪个槽挑点位；null = 挑点弹窗没开。 */
  pickingFieldKey: Ref<string | null>
  /** 正在挑点位的那一行给人看的名字；弹窗没开时是 null。 */
  pickingLabel: ComputedRef<string | null>
  /** 挑点弹窗回来的那一下。 */
  pickPoint: (point: CollectPoint) => void
  /** 弹窗的开关回传；关上时结束这一次挑点。 */
  closePicker: (isOpen: boolean) => void
  /** 缝合好的实时读数，喂给编辑视口；配置还没读出来时是 undefined。 */
  liveValues: ComputedRef<TwinSceneValues | undefined>
  /** 取一个绑定读取器，运行态预览按它自己求值；每次求值都要重新调。 */
  readBinding: () => BindingValueReader
  datasetWarning: ComputedRef<string>
  /**
   * 取一个点位此刻的快照；没收到过给 undefined。
   * ⚠ 助手的 `dashboard.read_values` 走它，与视口读的是同一份缓存。
   */
  readSample: ReadPointSample
}

/** 挑点完成后创建完整绑定；取消或已删除的行不落草稿。 */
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
 * 装上绑定与实时读数。须在 setup 内调用。
 * @param doc 孪生文档态；null = 还没读出来，此时全部动作都是空操作
 * @param dashboardId 这段孪生所在的大屏 id
 * @param nodeId 这段孪生所在的节点 id；新建的绑定挂在它上面
 * @param config 归一化后的孪生配置；null = 还没读出来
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

/** 主视口不能把静态回退文案误当作当前台账读数。 */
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
