<script setup lang="ts">
/** @fileoverview 2D 孪生模块渲染组件，绑定场景配置、节点与连线实时读数、取数状态提示与节点点击联动。 */
import type {
  InteractionEvent,
  ModuleMeta,
  ModuleSlotMeta,
} from '@dt/contracts'
import {
  TWIN_2D_BUILTIN_NODE_STYLES,
  TWIN_2D_CONFIG_KEY,
  TWIN_2D_DEFAULT_FIT_PADDING,
  TWIN_2D_DEFAULT_FLOW_SPEED,
  TWIN_2D_EDGE_BINDING_KEY,
  TWIN_2D_EDGE_PRESETS,
  TWIN_2D_EDGE_ROW_SLOTS,
  TWIN_2D_FIT_MODES,
  TWIN_2D_MAX_FIT_PADDING,
  TWIN_2D_MAX_FLOW_SPEED,
  TWIN_2D_MIN_FIT_PADDING,
  TWIN_2D_MIN_FLOW_SPEED,
  TWIN_2D_NODE_BINDING_KEY,
  TWIN_2D_STATUS_BINDING_KEY,
  TWIN_2D_VIEW_BINDINGS,
  Twin2dStage,
  clamp,
  edgeRowFieldKey,
  formatSlotValue,
  normalizeTwin2dConfig,
  twin2dBindingRows,
  twin2dValues,
  uniqueBy,
} from '@dt/twin2d'
import type {
  Twin2dBindingRow,
  Twin2dEdgeRowSlot,
  Twin2dEdgeState,
  Twin2dSlotFormat,
  Twin2dSlotRead,
  Twin2dSlotState,
  Twin2dStatus,
} from '@dt/twin2d'
import { DtHelpTip } from '@dt/ui'
import { computed } from 'vue'

import ModulePanel from '../../shared/ModulePanel.vue'
import {
  readBoolean,
  readEnum,
  readNumber,
  readText,
} from '../../shared/config'
import { toDeviceStatus } from '../../shared/status'
import { boolFromValue, reverseFromValue } from './edgeState'
import type { DeviceStatus } from '../../shared/status'

const props = defineProps<{
  config: Record<string, unknown>
  values: Record<string, unknown>
  meta?: ModuleMeta
}>()

const emit = defineEmits<{ interaction: [InteractionEvent] }>()

// 设备状态到 2D 节点渲染状态的覆盖映射
const STATUS_OVERLAY: Record<DeviceStatus, Twin2dStatus | null> = {
  running: 'online',
  standby: 'warning',
  alarm: 'alarm',
  offline: 'offline',
  unknown: null,
}

// 连线标签读数的默认格式化口径
const EDGE_LABEL_FORMAT: Twin2dSlotFormat = {
  precision: null,
  unit: '',
  enumMap: {},
  placeholder: '',
  format: 'auto',
}

const KEY_SEP = '\u0000' // 节点标识与槽键拼接分隔符
const EDGE_ACTIVE_FALLBACK = true // 连线活跃状态默认回退值
const REASON_SEP = '；' // 多条异常详情分隔符
const NODE_SELECTOR = '.t2-node' // 节点元素选择器
const NODE_ID_ATTR = 'data-id' // 节点标识属性名

/** 单个槽位读数的状态档位与原因说明。 */
interface Twin2dSlotGear {
  state: Twin2dSlotState
  reason: string
}

const OK_GEAR: Twin2dSlotGear = { state: 'ok', reason: '' } // 正常槽位状态
const UNBOUND_GEAR: Twin2dSlotGear = { state: 'unbound', reason: '' } // 未绑定槽位状态

/** 整块画布汇总状态角标内容。 */
interface Twin2dReadout {
  tone: 'pending' | 'error'
  text: string
  detail: string
}

const title = computed(() => readText(props.config.title))

const scene = computed(() =>
  normalizeTwin2dConfig(props.config[TWIN_2D_CONFIG_KEY]),
)

const showSprite = computed(() => readBoolean(props.config.showSprite, true))

const stageView = computed(() => ({
  fitMode: readEnum(props.config.fitMode, TWIN_2D_FIT_MODES, 'contain'),
  fitPadding: clamp(
    readNumber(props.config.fitPadding, TWIN_2D_DEFAULT_FIT_PADDING),
    TWIN_2D_MIN_FIT_PADDING,
    TWIN_2D_MAX_FIT_PADDING,
  ),
  animateFlow: readBoolean(props.config.animateFlow),
  flowSpeed: clamp(
    readNumber(props.config.flowSpeed, TWIN_2D_DEFAULT_FLOW_SPEED),
    TWIN_2D_MIN_FLOW_SPEED,
    TWIN_2D_MAX_FLOW_SPEED,
  ),
}))

const nodeStyles = computed(() =>
  uniqueBy(
    [...scene.value.styles, ...TWIN_2D_BUILTIN_NODE_STYLES],
    (style) => style.id,
  ),
)

const edgeStyles = computed(() =>
  uniqueBy(
    [...scene.value.edgeStyles, ...TWIN_2D_EDGE_PRESETS],
    (style) => style.id,
  ),
)

const rows = computed(() => ({
  [TWIN_2D_NODE_BINDING_KEY]: props.values[TWIN_2D_NODE_BINDING_KEY],
  [TWIN_2D_STATUS_BINDING_KEY]: props.values[TWIN_2D_STATUS_BINDING_KEY],
  [TWIN_2D_EDGE_BINDING_KEY]: props.values[TWIN_2D_EDGE_BINDING_KEY],
}))

const stitched = computed(() => twin2dValues(scene.value, rows.value))

const bindingRows = computed(() => twin2dBindingRows(scene.value))

/**
 * 将节点状态槽原始值映射为节点渲染状态。
 * @param raw 节点状态槽原始值
 */
function resolveNodeStatus(raw: unknown): Twin2dStatus | null {
  if (typeof raw === 'boolean') return raw ? 'online' : 'offline'
  return STATUS_OVERLAY[toDeviceStatus(raw)]
}

const statusOverride = computed<Readonly<Record<string, Twin2dStatus | null>>>(
  () => {
    const out: Record<string, Twin2dStatus | null> = {}
    Object.setPrototypeOf(out, null)
    for (const [nodeId, raw] of Object.entries(stitched.value.status)) {
      out[nodeId] = resolveNodeStatus(raw)
    }
    return out
  },
)

/**
 * 格式化连线标签读数文本。
 * @param raw 连线标签子槽原始值
 */
function edgeLabelText(raw: unknown): string {
  if (raw === null || raw === undefined || raw === '') return ''
  return formatSlotValue(raw, EDGE_LABEL_FORMAT)
}

/**
 * 生成指定连线子槽的绑定字段键。
 * @param index 连线索引
 * @param sub 连线子槽名称
 */
function edgeFieldKey(index: number, sub: Twin2dEdgeRowSlot): string {
  return edgeRowFieldKey(index, sub)
}

/**
 * 判断绑定字段当前是否处于等待或失败状态。
 * @param fieldKey 绑定字段键
 */
function isUnavailable(fieldKey: string): boolean {
  const state = props.meta?.slots?.[fieldKey]?.state
  return state === 'pending' || state === 'error'
}

/**
 * 判断指定连线是否已有子槽接入运行态。
 * @param index 连线索引
 */
function hasEdgeRuntime(index: number): boolean {
  return TWIN_2D_EDGE_ROW_SLOTS.some(
    (sub) => props.meta?.slots?.[edgeFieldKey(index, sub)] !== undefined,
  )
}

const edgeStates = computed<Readonly<Record<string, Twin2dEdgeState>>>(() => {
  const out: Record<string, Twin2dEdgeState> = {}
  Object.setPrototypeOf(out, null)
  for (const [index, edge] of scene.value.edges.entries()) {
    const reading = stitched.value.edges[edge.id]
    if (reading === undefined && !hasEdgeRuntime(index)) continue
    const activeKey = edgeFieldKey(index, 'active')
    const directionKey = edgeFieldKey(index, 'direction')
    const valueKey = edgeFieldKey(index, 'value')
    out[edge.id] = {
      active: isUnavailable(activeKey)
        ? false
        : boolFromValue(reading?.active, EDGE_ACTIVE_FALLBACK),
      reversed: isUnavailable(directionKey)
        ? false
        : reverseFromValue(reading?.direction),
      label: isUnavailable(valueKey) ? '—' : edgeLabelText(reading?.value),
    }
  }
  return out
})

const slotFieldKeys = computed(() => {
  const keys = new Map<string, string>()
  for (const row of twin2dBindingRows(scene.value)) {
    if (row.slotKey !== TWIN_2D_NODE_BINDING_KEY) continue
    keys.set(`${row.entityId}${KEY_SEP}${row.entitySlot}`, row.fieldKey)
  }
  return keys
})

/**
 * 查询指定节点槽位的取数状态与失败原因。
 * @param nodeId 节点标识
 * @param key 槽位键名
 */
function gearOf(nodeId: string, key: string): Twin2dSlotGear {
  const table = props.meta?.slots
  const field = slotFieldKeys.value.get(`${nodeId}${KEY_SEP}${key}`)
  if (table === undefined || field === undefined) return OK_GEAR
  const slot = table[field]
  if (slot === undefined) return UNBOUND_GEAR
  if (slot.state === 'ok') return OK_GEAR
  return { state: slot.state, reason: slot.message ?? '' }
}

/**
 * 读取指定节点槽位的读数与状态信息。
 * @param nodeId 节点标识
 * @param key 槽位键名
 */
function readSlot(nodeId: string, key: string): Twin2dSlotRead | null {
  const read = stitched.value.readSlot(nodeId, key)
  return read === null ? null : { ...read, ...gearOf(nodeId, key) }
}

const live = computed(() => ({
  status: statusOverride.value,
  slots: stitched.value.slots,
  readSlot,
  edges: edgeStates.value,
}))

/**
 * 查找绑定字段键所属的实体绑定行。
 * @param fieldKey 绑定字段键
 */
function rowOf(fieldKey: string): Twin2dBindingRow | undefined {
  return bindingRows.value.find(
    (row) =>
      row.fieldKey === fieldKey ||
      fieldKey.startsWith(`${row.slotKey}[${row.index}].`),
  )
}

/**
 * 生成绑定字段键对应的可读标签。
 * @param fieldKey 绑定字段键
 */
function issueLabel(fieldKey: string): string {
  const row = rowOf(fieldKey)
  if (row === undefined) return fieldKey
  const separator = fieldKey.lastIndexOf('.')
  const sub = separator < 0 ? '' : fieldKey.slice(separator + 1)
  const spec = TWIN_2D_VIEW_BINDINGS.find((item) => item.key === row.slotKey)
  const label = spec?.arrayFields?.find((item) => item.key === sub)?.label
  const suffix = label === undefined ? '' : ` · ${label}`
  return `${row.label}（${row.entityId}）${suffix}`
}

/**
 * 将局部异常槽位整理为可读的详情文本。
 * @param issues 异常槽位条目列表
 * @param fallback 缺少具体原因时的默认提示
 */
function issueDetails(
  issues: readonly [string, ModuleSlotMeta][],
  fallback: string,
): string {
  return issues
    .map(([fieldKey, slot]) => {
      const message = slot.message?.trim() || fallback
      return `${issueLabel(fieldKey)}：${message}`
    })
    .join(REASON_SEP)
}

const readout = computed<Twin2dReadout | null>(() => {
  const all = Object.values(props.meta?.slots ?? {})
  const entries = Object.entries(props.meta?.slots ?? {})
  const failed = entries.filter((entry) => entry[1].state === 'error')
  if (failed.length > 0) {
    return {
      tone: 'error',
      text: `${failed.length} 个读数获取失败`,
      detail: issueDetails(failed, '取数失败'),
    }
  }
  const waiting = all.filter((slot) => slot.state === 'pending').length
  if (waiting === 0) return null
  const pending = entries.filter((entry) => entry[1].state === 'pending')
  return {
    tone: 'pending',
    text: `正在等待 ${waiting} 个读数`,
    detail: issueDetails(pending, '等待首帧'),
  }
})

/**
 * 处理画布点击并在命中节点时触发选择联动事件。
 * @param event 鼠标点击事件
 */
function onCanvasClick(event: MouseEvent): void {
  const target = event.target
  if (!(target instanceof Element)) return
  const nodeId = target.closest(NODE_SELECTOR)?.getAttribute(NODE_ID_ATTR) ?? ''
  if (nodeId === '') return
  if (props.meta?.interactive === true) event.stopPropagation()
  emit('interaction', { event: 'select', value: nodeId })
}
</script>

<template>
  <ModulePanel :title="title">
    <div
      class="dt-twin2d"
      :class="{ 'dt-twin2d--no-sprite': !showSprite }"
      @click="onCanvasClick"
    >
      <Twin2dStage
        :canvas="scene.canvas"
        :nodes="scene.nodes"
        :edges="scene.edges"
        :marks="scene.marks"
        :node-styles="nodeStyles"
        :edge-styles="edgeStyles"
        :view="stageView"
        :live="live"
      />
      <p
        v-if="readout !== null"
        class="dt-twin2d__readout"
        :class="`dt-twin2d__readout--${readout.tone}`"
      >
        {{ readout.text }}
        <DtHelpTip
          v-if="readout.detail !== ''"
          :text="readout.detail"
          label="查看绑定详情"
        />
      </p>
    </div>
  </ModulePanel>
</template>

<style scoped lang="scss">
.dt-twin2d {
  position: relative;
  width: 100%;
  height: 100%;
  min-height: 0;
  overflow: hidden;
}

.dt-twin2d--no-sprite :deep(use) {
  display: none;
}

.dt-twin2d__readout {
  position: absolute;
  display: flex;
  align-items: center;
  gap: 4px;
  right: 8px;
  bottom: 6px;
  margin: 0;
  font-size: 12px;
  line-height: 1.4;
}

.dt-twin2d__readout--pending {
  animation: dt-twin2d-breathe 1.6s ease-in-out infinite;
  color: var(--text-disabled);
  opacity: 0.45;
}

.dt-twin2d__readout--error {
  color: var(--state-danger);
}

@media (prefers-reduced-motion: reduce) {
  .dt-twin2d__readout--pending {
    animation: none;
  }
}
</style>
