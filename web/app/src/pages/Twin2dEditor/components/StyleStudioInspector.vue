<script setup lang="ts">
/** @fileoverview 节点样式工作台右侧属性检查器，按当前选中目标展示并编辑样式根、图元、引脚、数据槽或变体属性。 */
import { TWIN_2D_DEFAULT_STATUSES, TWIN_2D_OUTLINE_KINDS } from '@dt/twin2d'
import type {
  Twin2dConfig,
  Twin2dDefaultStatus,
  Twin2dNodeSize,
  Twin2dNodeStyle,
  Twin2dOutlineKind,
  Twin2dPort,
  Twin2dPrim,
  Twin2dSlot,
  Twin2dVariant,
} from '@dt/twin2d'
import { DtButton, DtInput, DtNotice, DtNumberInput, DtSelect } from '@dt/ui'
import { computed } from 'vue'

import { fieldsChanged } from '../scripts/inspectorFields'
import type { Twin2dOrderMove } from '../scripts/nodeOps'
import { findTwin2dPrim, updatePrim } from '../scripts/primOps'
import { TWIN_2D_PRIM_KIND_LABELS } from '../scripts/primTreeRows'
import type { Twin2dPointSeq } from '../scripts/shapeText'
import {
  restoreBuiltinNodeStyle,
  twin2dNodeStyleOrigin,
  twin2dNodeStyleUsage,
  updateNodeStyle,
  updateVariant,
} from '../scripts/styleOps'
import { STUDIO_PORT_PRESETS } from '../scripts/styleStudioOps'
import type { Twin2dStudioTarget } from '../scripts/styleStudioOps'
import {
  diffPrimToPatch,
  effectivePrimForVariant,
  patchedPrimKeys,
  variantDisplayLabel,
  withVariantPrimPatch,
} from '../scripts/styleStudioVariants'
import StyleStudioRecRoot from './StyleStudioRecRoot.vue'
import ColorField from './fields/ColorField.vue'
import PortList from './fields/PortList.vue'
import SlotList from './fields/SlotList.vue'
import PrimFields from './inspector/PrimFields.vue'
import VariantFields from './inspector/VariantFields.vue'

const SIZE_RANGE = { min: 1, step: 1, precision: 0 } // 节点默认尺寸输入范围
const OUTLINE_R_RANGE = { min: 0, step: 1, precision: 0 } // 连接轮廓圆角输入范围

// 默认运行状态显示名称
const STATUS_LABELS: Readonly<Record<Twin2dDefaultStatus, string>> = {
  online: '在线',
  offline: '离线',
  warning: '告警',
  alarm: '报警',
  hidden: '隐藏状态点',
}

// 连接轮廓类型显示名称
const OUTLINE_LABELS: Readonly<Record<Twin2dOutlineKind, string>> = {
  rect: '矩形',
  round: '圆角',
  ellipse: '椭圆',
  capsule: '胶囊',
}

// 默认运行状态下拉选项
const STATUS_OPTIONS = TWIN_2D_DEFAULT_STATUSES.map((value) => ({
  value,
  label: STATUS_LABELS[value],
}))

const props = defineProps<{
  config: Twin2dConfig
  nodeStyle: Twin2dNodeStyle
  target: Twin2dStudioTarget
  recordingVariant?: Twin2dVariant | null
  pickedPoints?: Twin2dPointSeq | null
  canPickVec?: boolean
}>()

const emit = defineEmits<{
  change: [config: Twin2dConfig]
  merge: [config: Twin2dConfig, key: string]
  endMerge: []
  selectRoot: []
  pickPrim: [primId: string]
  selectPort: [portId: string]
  selectSlot: [slotKey: string]
  copyPrim: []
  removePrim: [primId: string]
  removeVariant: [variantId: string]
  moveVariant: [variantId: string, move: Twin2dOrderMove]
  exitRecording: []
  startVecPick: [target: 'poly' | 'path']
  endVecPick: []
}>()

const recording = computed<Twin2dVariant | null>(
  () => props.recordingVariant ?? null,
)

const origin = computed(() =>
  twin2dNodeStyleOrigin(props.config, props.nodeStyle.id),
)

const portUsage = computed<Readonly<Record<string, number>>>(() => {
  const users = new Set(twin2dNodeStyleUsage(props.config, props.nodeStyle.id))
  const counts = new Map(props.nodeStyle.ports.map((port) => [port.id, 0]))
  for (const edge of props.config.edges) {
    for (const end of [edge.from, edge.to]) {
      const seen = counts.get(end.portId)
      if (seen !== undefined && users.has(end.nodeId)) {
        counts.set(end.portId, seen + 1)
      }
    }
  }
  return Object.fromEntries(counts)
})

const activePrim = computed<Twin2dPrim | null>(() => {
  const target = props.target
  if (target.kind !== 'prim') return null
  return findTwin2dPrim(props.nodeStyle.prims, target.id)?.prim ?? null
})

const inspectedPrim = computed<Twin2dPrim | null>(() => {
  const base = activePrim.value
  if (base === null) return null
  const rec = recording.value
  if (rec === null) return base
  return effectivePrimForVariant(base, rec.patch[base.id])
})

const activePatchKeys = computed<readonly string[]>(() => {
  const base = activePrim.value
  return base === null ? [] : patchedPrimKeys(recording.value, base.id)
})

const activePort = computed<Twin2dPort | null>(() => {
  const target = props.target
  if (target.kind !== 'port') return null
  const id = target.id
  return props.nodeStyle.ports.find((p) => p.id === id) ?? null
})

const otherPortIds = computed(() =>
  props.nodeStyle.ports
    .map((p) => p.id)
    .filter((id) => id !== activePort.value?.id),
)

const activeSlot = computed<Twin2dSlot | null>(() => {
  const target = props.target
  if (target.kind !== 'slot') return null
  const key = target.key
  return props.nodeStyle.slots.find((s) => s.key === key) ?? null
})

const otherSlotKeys = computed(() =>
  props.nodeStyle.slots
    .map((s) => s.key)
    .filter((key) => key !== activeSlot.value?.key),
)

const activeVariantSeat = computed(() => {
  const target = props.target
  if (target.kind !== 'variant') return -1
  const id = target.id
  return props.nodeStyle.variants.findIndex((v) => v.id === id)
})

const activeVariant = computed<Twin2dVariant | null>(() => {
  const seat = activeVariantSeat.value
  return seat >= 0 ? (props.nodeStyle.variants[seat] ?? null) : null
})

/** 生成应用指定样式字段更新后的配置。 @param patch 样式局部变更 */
function patched(patch: Partial<Omit<Twin2dNodeStyle, 'id'>>): Twin2dConfig {
  return updateNodeStyle(props.config, props.nodeStyle, patch)
}

/** 提交样式根属性变更。 @param patch 样式局部变更 */
function writeStyle(patch: Partial<Omit<Twin2dNodeStyle, 'id'>>): void {
  if (fieldsChanged({ ...props.nodeStyle }, { ...patch })) {
    emit('change', patched(patch))
  }
}

/** 提交可合并撤销的样式根属性变更。 @param patch 样式局部变更 @param field 字段标识 */
function writeStyleMerged(
  patch: Partial<Omit<Twin2dNodeStyle, 'id'>>,
  field: string,
): void {
  if (fieldsChanged({ ...props.nodeStyle }, { ...patch })) {
    emit('merge', patched(patch), `style:${props.nodeStyle.id}:${field}`)
  }
}

/** 更新样式默认宽或高。 @param axis 尺寸轴向 @param value 目标尺寸值 */
function writeSize(axis: 'w' | 'h', value: number): void {
  const cur = props.nodeStyle.size
  const size: Twin2dNodeSize =
    axis === 'w' ? { ...cur, w: value } : { ...cur, h: value }
  if (size.w !== cur.w || size.h !== cur.h) {
    emit('merge', patched({ size }), `style:${props.nodeStyle.id}:size`)
  }
}

/** 设置连接轮廓类型。 @param kind 目标轮廓类型 */
function setOutlineKind(kind: Twin2dOutlineKind): void {
  if (kind === props.nodeStyle.outline.kind) return
  emit('change', patched({ outline: { ...props.nodeStyle.outline, kind } }))
}

/** 更新圆角连接轮廓半径。 @param r 目标圆角半径 */
function writeOutlineR(r: number): void {
  if (r === props.nodeStyle.outline.r) return
  emit(
    'merge',
    patched({ outline: { ...props.nodeStyle.outline, r } }),
    `style:${props.nodeStyle.id}:outline-r`,
  )
}

/** 设置节点默认运行状态。 @param value 状态值 */
function setStatus(value: string): void {
  const found = TWIN_2D_DEFAULT_STATUSES.find((item) => item === value)
  if (found !== undefined) writeStyle({ defaultStatus: found })
}

/** 将当前样式恢复为内置定义。 */
function restore(): void {
  const next = restoreBuiltinNodeStyle(props.config, props.nodeStyle.id)
  if (next !== props.config) emit('change', next)
}

/** 提交选中图元修改或当前录制变体的图元差异。 @param next 修改后的图元 */
function onPrim(next: Twin2dPrim): void {
  const rec = recording.value
  const base = activePrim.value
  if (rec !== null && base !== null) {
    const patch = diffPrimToPatch(base, next)
    const nextVariant = withVariantPrimPatch(rec, base.id, patch)
    onVariant(nextVariant)
    return
  }
  const updated = updatePrim(props.config, props.nodeStyle, next)
  if (updated !== props.config) {
    emit('merge', updated, `style:${props.nodeStyle.id}:prim:${next.id}`)
  }
}

/** 清除当前图元在录制变体中的属性覆盖。 */
function onResetPrimPatch(): void {
  const rec = recording.value
  const base = activePrim.value
  if (rec === null || base === null) return
  const nextVariant = withVariantPrimPatch(rec, base.id, {})
  const updated = updateVariant(props.config, props.nodeStyle, nextVariant)
  if (updated !== props.config) emit('change', updated)
}

/** 更新或删除当前选中的单个引脚。 @param ports 编辑后的引脚列表 */
function onSinglePort(ports: readonly Twin2dPort[]): void {
  const current = activePort.value
  if (current === null) return
  const edited = ports[0]
  if (edited === undefined) {
    const rest = props.nodeStyle.ports.filter((p) => p.id !== current.id)
    emit('change', patched({ ports: rest }))
    emit('selectRoot')
    return
  }
  const merged = props.nodeStyle.ports.map((p) =>
    p.id === current.id ? edited : p,
  )
  emit('merge', patched({ ports: merged }), `style:${props.nodeStyle.id}:ports`)
  if (edited.id !== current.id) emit('selectPort', edited.id)
}

/** 将当前选中引脚移动到指定边的预设中点。 @param side 目标边方向 @param t 轮廓周长位置参数 */
function applyPortPreset(side: Twin2dPort['side'], t: number): void {
  const current = activePort.value
  if (current === null) return
  const next: Twin2dPort = { ...current, at: { kind: 'perim', t }, side }
  const ports = props.nodeStyle.ports.map((p) =>
    p.id === current.id ? next : p,
  )
  emit('change', patched({ ports }))
}

/** 更新或删除当前选中的单个数据槽。 @param slots 编辑后的数据槽列表 */
function onSingleSlot(slots: readonly Twin2dSlot[]): void {
  const current = activeSlot.value
  if (current === null) return
  const edited = slots[0]
  if (edited === undefined) {
    const rest = props.nodeStyle.slots.filter((s) => s.key !== current.key)
    emit('change', patched({ slots: rest }))
    emit('selectRoot')
    return
  }
  const merged = props.nodeStyle.slots.map((s) =>
    s.key === current.key ? edited : s,
  )
  emit('merge', patched({ slots: merged }), `style:${props.nodeStyle.id}:slots`)
  if (edited.key !== current.key) emit('selectSlot', edited.key)
}

/** 提交状态变体的属性变更。 @param next 更新后的变体 */
function onVariant(next: Twin2dVariant): void {
  const updated = updateVariant(props.config, props.nodeStyle, next)
  if (updated !== props.config) {
    emit('merge', updated, `style:${props.nodeStyle.id}:variant:${next.id}`)
  }
}
</script>

<template>
  <aside
    class="t2si-root flex h-full min-h-0 flex-col bg-surface-panel"
    aria-label="样式属性检查器"
    data-test="style-studio-inspector"
    @focusout="emit('endMerge')"
  >
    <div
      class="flex shrink-0 items-center justify-between gap-2 border-b border-border-subtle px-3 py-2"
    >
      <span class="truncate text-xs font-medium text-text-primary">
        <template v-if="activePrim !== null">
          {{ TWIN_2D_PRIM_KIND_LABELS[activePrim.kind] }} · {{ activePrim.id }}
        </template>
        <template v-else-if="activePort !== null">
          引脚 · {{ activePort.name || activePort.id }}
        </template>
        <template v-else-if="activeSlot !== null">
          数据槽 · {{ activeSlot.label || activeSlot.key }}
        </template>
        <template v-else-if="activeVariant !== null">
          变体 #{{ activeVariantSeat + 1 }}
        </template>
        <template v-else-if="recording !== null">
          录制 · {{ variantDisplayLabel(recording) }}
        </template>
        <template v-else>样式基础属性</template>
      </span>

      <div class="flex shrink-0 items-center gap-1">
        <DtButton
          v-if="activePrim !== null && recording === null"
          size="xs"
          variant="ghost"
          intent="neutral"
          icon="copy"
          aria-label="复制图元"
          data-test="studio-insp-copy-prim"
          @click="emit('copyPrim')"
        />
        <DtButton
          v-if="activePrim !== null && recording === null"
          size="xs"
          variant="ghost"
          intent="danger"
          icon="trash"
          aria-label="删除图元"
          data-test="studio-insp-remove-prim"
          @click="emit('removePrim', activePrim.id)"
        />
        <DtButton
          v-if="activeVariant !== null"
          size="xs"
          variant="ghost"
          intent="danger"
          icon="trash"
          aria-label="删除变体"
          data-test="studio-insp-remove-variant"
          @click="emit('removeVariant', activeVariant.id)"
        />
        <DtButton
          v-if="target.kind !== 'root'"
          size="xs"
          variant="ghost"
          intent="neutral"
          icon="close"
          aria-label="返回样式基础属性"
          title="返回样式基础属性"
          data-test="studio-insp-back-root"
          @click="emit('selectRoot')"
        />
      </div>
    </div>

    <div class="min-h-0 flex-1 overflow-y-auto p-3">
      <div
        v-if="inspectedPrim !== null"
        class="flex flex-col gap-2"
        data-test="studio-insp-prim"
      >
        <div
          v-if="recording !== null"
          class="flex items-center justify-between gap-2 rounded border border-state-warning/50 bg-state-warning/10 px-2 py-1.5 text-2xs"
          data-test="studio-rec-prim-bar"
        >
          <span class="min-w-0 truncate text-text-primary">
            {{
              activePatchKeys.length > 0
                ? `变体录制 · 已覆盖 ${activePatchKeys.length} 项`
                : '变体录制 · 沿用基准（修改即记录差异）'
            }}
          </span>
          <DtButton
            size="xs"
            variant="ghost"
            intent="warning"
            icon="refresh-cw"
            :disabled="activePatchKeys.length === 0"
            data-test="studio-rec-reset-prim"
            @click="onResetPrimPatch"
          >
            重置覆盖
          </DtButton>
        </div>
        <PrimFields
          :model-value="inspectedPrim"
          :slots="nodeStyle.slots"
          :picked="pickedPoints ?? null"
          :can-pick="canPickVec === true"
          @update:model-value="onPrim"
          @pick="emit('startVecPick', $event)"
          @pick-end="emit('endVecPick')"
          @blur="emit('endMerge')"
        />
      </div>

      <div
        v-else-if="activePort !== null"
        class="flex flex-col gap-2.5"
        data-test="studio-insp-port"
      >
        <div class="flex flex-col gap-1">
          <span class="text-2xs text-text-secondary">快捷贴边中点</span>
          <div class="grid grid-cols-4 gap-1">
            <DtButton
              v-for="preset in STUDIO_PORT_PRESETS"
              :key="preset.side"
              size="xs"
              variant="soft"
              :intent="
                activePort.at.kind === 'perim' && activePort.at.t === preset.t
                  ? 'primary'
                  : 'neutral'
              "
              :data-test="`studio-port-preset-${preset.side}`"
              @click="applyPortPreset(preset.side, preset.t)"
            >
              {{ preset.label }}
            </DtButton>
          </div>
        </div>
        <PortList
          :model-value="[activePort]"
          :usage="portUsage"
          :reserved-ids="otherPortIds"
          hide-add
          @update:model-value="onSinglePort"
          @blur="emit('endMerge')"
        />
      </div>

      <div v-else-if="activeSlot !== null" data-test="studio-insp-slot">
        <SlotList
          :model-value="[activeSlot]"
          :reserved-keys="otherSlotKeys"
          hide-add
          @update:model-value="onSingleSlot"
          @blur="emit('endMerge')"
        />
      </div>

      <div v-else-if="activeVariant !== null" data-test="studio-insp-variant">
        <VariantFields
          :model-value="activeVariant"
          :prims="nodeStyle.prims"
          :slots="nodeStyle.slots"
          :order="activeVariantSeat"
          :total="nodeStyle.variants.length"
          @update:model-value="onVariant"
          @move="emit('moveVariant', activeVariant.id, $event)"
          @blur="emit('endMerge')"
        />
      </div>

      <StyleStudioRecRoot
        v-else-if="recording !== null"
        :variant="recording"
        :prims="nodeStyle.prims"
        :slots="nodeStyle.slots"
        @update="onVariant"
        @pick-prim="emit('pickPrim', $event)"
        @exit-recording="emit('exitRecording')"
        @blur="emit('endMerge')"
      />

      <div v-else class="flex flex-col gap-3" data-test="studio-insp-root">
        <DtNotice v-if="origin === 'builtin'" intent="info" icon="alert-circle">
          修改内置样式会在当前图创建同 ID 自定义覆盖，内置样式库保持不变。
        </DtNotice>
        <div v-else-if="origin === 'override'" class="flex flex-col gap-1.5">
          <DtNotice intent="warning" icon="alert-triangle">
            当前样式已覆盖内置样式，修改仅对本图生效。
          </DtNotice>
          <DtButton
            size="sm"
            variant="soft"
            intent="neutral"
            icon="refresh-cw"
            data-test="studio-root-restore"
            @click="restore"
          >
            恢复内置
          </DtButton>
        </div>

        <DtInput
          :model-value="nodeStyle.name"
          label="样式名"
          placeholder="板式换热器"
          size="sm"
          data-test="studio-style-name"
          @update:model-value="writeStyleMerged({ name: $event }, 'name')"
        />

        <DtInput
          :model-value="nodeStyle.category"
          label="调色板分栏"
          hint="仅用于调色板分组，不影响节点显示。"
          size="sm"
          data-test="studio-style-category"
          @update:model-value="
            writeStyleMerged({ category: $event }, 'category')
          "
        />

        <div class="grid grid-cols-2 gap-1.5">
          <DtNumberInput
            :model-value="nodeStyle.size.w"
            :range="SIZE_RANGE"
            label="默认宽度"
            unit="px"
            size="sm"
            :steppers="false"
            data-test="studio-style-w"
            @update:model-value="writeSize('w', $event ?? nodeStyle.size.w)"
          />
          <DtNumberInput
            :model-value="nodeStyle.size.h"
            :range="SIZE_RANGE"
            label="默认高度"
            unit="px"
            size="sm"
            :steppers="false"
            data-test="studio-style-h"
            @update:model-value="writeSize('h', $event ?? nodeStyle.size.h)"
          />
        </div>

        <section class="flex flex-col gap-1.5">
          <span class="text-xs font-medium text-text-secondary">连接轮廓</span>
          <div
            class="grid grid-cols-4 gap-1"
            role="group"
            aria-label="连接轮廓"
          >
            <DtButton
              v-for="kind in TWIN_2D_OUTLINE_KINDS"
              :key="kind"
              size="xs"
              :variant="nodeStyle.outline.kind === kind ? 'soft' : 'outline'"
              :intent="nodeStyle.outline.kind === kind ? 'primary' : 'neutral'"
              :data-test="`studio-outline-${kind}`"
              @click="setOutlineKind(kind)"
            >
              {{ OUTLINE_LABELS[kind] }}
            </DtButton>
          </div>
          <DtNumberInput
            v-if="nodeStyle.outline.kind === 'round'"
            :model-value="nodeStyle.outline.r"
            :range="OUTLINE_R_RANGE"
            label="轮廓圆角"
            unit="px"
            hint="最大为短边的一半。"
            size="sm"
            :steppers="false"
            data-test="studio-outline-r"
            @update:model-value="writeOutlineR($event ?? nodeStyle.outline.r)"
          />
        </section>

        <DtSelect
          :model-value="nodeStyle.defaultStatus"
          :options="STATUS_OPTIONS"
          label="默认状态"
          size="sm"
          data-test="studio-style-status"
          @update:model-value="setStatus"
        />

        <ColorField
          :model-value="nodeStyle.accent"
          fallback=""
          label="强调色"
          hint="留空跟随主题，节点级强调色优先。"
          data-test="studio-style-accent"
          @update:model-value="writeStyleMerged({ accent: $event }, 'accent')"
          @blur="emit('endMerge')"
        />
      </div>
    </div>
  </aside>
</template>

<style scoped lang="scss">
@use '@/styles/twin-inspector-grids' as grids;

.t2si-root {
  @include grids.fields;
}
</style>
