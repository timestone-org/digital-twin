<script setup lang="ts">
/**
 * @fileoverview 节点样式工作台画布底部栏，提供快速插入图元与引脚工具条、
 * 交互态与运行状态模拟控制以及实际尺寸缩略预览。
 */
import {
  TWIN_2D_PRIM_KINDS,
  TWIN_2D_STATES,
  TWIN_2D_STATUSES,
  Twin2dNodeBox,
} from '@dt/twin2d'
import type {
  Twin2dNodeStyle,
  Twin2dPrimKind,
  Twin2dState,
  Twin2dStatus,
} from '@dt/twin2d'
import { DtButton, DtIcon, DtNumberInput, DtSelect } from '@dt/ui'
import { computed, ref } from 'vue'

import { enumOptions } from '../scripts/inspectorFields'
import {
  TWIN_2D_PRIM_KIND_ICONS,
  TWIN_2D_PRIM_KIND_LABELS,
} from '../scripts/primTreeRows'
import {
  TWIN_2D_PREVIEW_STATE_LABELS,
  TWIN_2D_PREVIEW_STATUS_LABELS,
  twin2dPreviewFit,
} from '../scripts/stylePreview'
import type { Twin2dPreviewShot } from '../scripts/stylePreview'
import type { Twin2dStudioTool } from '../scripts/styleStudioOps'
import StyleStudioSlotSim from './StyleStudioSlotSim.vue'

const MINI_BOX = { w: 66, h: 36 } // 缩略预览框尺寸
const SAMPLE_RANGE = { step: 1 } // 示例读数输入步进
const STATUS_INHERIT = '' // 沿用样式默认状态的选项值

// 模拟运行状态下拉选项
const STATUS_OPTIONS = [
  { value: STATUS_INHERIT, label: '跟样式缺省' },
  ...enumOptions(TWIN_2D_STATUSES, TWIN_2D_PREVIEW_STATUS_LABELS),
]

const EMPTY_OVERRIDES: Readonly<Record<string, unknown>> = Object.freeze({}) // 空的槽位模拟覆盖映射

const props = defineProps<{
  nodeStyle: Twin2dNodeStyle
  shots: readonly Twin2dPreviewShot[]
  tool: Twin2dStudioTool
  states: readonly Twin2dState[]
  status: string
  sample: number | undefined
  slotOverrides?: Readonly<Record<string, unknown>>
}>()

const emit = defineEmits<{
  setTool: [tool: Twin2dStudioTool]
  addPrim: [kind: Twin2dPrimKind]
  toggleState: [state: Twin2dState]
  'update:status': [status: string]
  'update:sample': [sample: number | undefined]
  'update:slotOverrides': [overrides: Record<string, unknown>]
}>()

const slotSimOpen = ref(false)

const overrides = computed(() => props.slotOverrides ?? EMPTY_OVERRIDES)
const overrideCount = computed(() => Object.keys(overrides.value).length)
const primaryShot = computed(() => props.shots[0] ?? null)

const statusOverride = computed<Twin2dStatus | null>(
  () => TWIN_2D_STATUSES.find((item) => item === props.status) ?? null,
)

/**
 * 更新底部模拟条选中的运行状态。
 * @param value 目标状态值
 */
function setStatus(value: string): void {
  emit(
    'update:status',
    TWIN_2D_STATUSES.find((item) => item === value) ?? STATUS_INHERIT,
  )
}
</script>

<template>
  <div class="t2sb-root" @pointerdown.stop>
    <div
      v-show="!slotSimOpen"
      class="t2sb-dock"
      role="toolbar"
      aria-label="快速插入"
    >
      <DtButton
        size="xs"
        :variant="tool === 'select' ? 'soft' : 'ghost'"
        :intent="tool === 'select' ? 'primary' : 'neutral'"
        icon="square-mouse-pointer"
        data-test="studio-tool-select"
        @click="emit('setTool', 'select')"
      >
        选择
      </DtButton>
      <span class="t2sb-sep" />
      <DtButton
        v-for="kind in TWIN_2D_PRIM_KINDS"
        :key="kind"
        size="xs"
        variant="ghost"
        intent="neutral"
        :icon="TWIN_2D_PRIM_KIND_ICONS[kind]"
        :data-test="`studio-dock-add-${kind}`"
        @click="emit('addPrim', kind)"
      >
        {{ TWIN_2D_PRIM_KIND_LABELS[kind] }}
      </DtButton>
      <span class="t2sb-sep" />
      <DtButton
        size="xs"
        :variant="tool === 'add-port' ? 'soft' : 'ghost'"
        :intent="tool === 'add-port' ? 'primary' : 'neutral'"
        icon="link"
        data-test="studio-tool-add-port"
        @click="emit('setTool', tool === 'add-port' ? 'select' : 'add-port')"
      >
        + 引脚
      </DtButton>
    </div>

    <div class="t2sb-sim-wrap">
      <StyleStudioSlotSim
        v-if="slotSimOpen && nodeStyle.slots.length > 0"
        :slots="nodeStyle.slots"
        :sample="sample ?? null"
        :overrides="overrides"
        :shot="primaryShot"
        @update:overrides="emit('update:slotOverrides', $event)"
        @close="slotSimOpen = false"
      />

      <div class="t2sb-sim" data-test="studio-sim-bar">
        <div class="t2sb-controls">
          <div class="t2sb-states">
            <DtButton
              v-for="item in TWIN_2D_STATES"
              :key="item"
              size="xs"
              :pressed="states.includes(item)"
              :data-test="`studio-sim-state-${item}`"
              @click="emit('toggleState', item)"
            >
              {{ TWIN_2D_PREVIEW_STATE_LABELS[item] }}
            </DtButton>
          </div>
          <DtSelect
            class="t2sb-status"
            :model-value="status"
            :options="STATUS_OPTIONS"
            size="sm"
            aria-label="模拟状态"
            data-test="studio-sim-status"
            @update:model-value="setStatus"
          />
          <DtNumberInput
            class="t2sb-sample"
            :model-value="sample"
            :range="SAMPLE_RANGE"
            placeholder="示例读数"
            size="sm"
            :steppers="false"
            aria-label="示例读数"
            data-test="studio-sim-sample"
            @update:model-value="emit('update:sample', $event)"
          />
          <DtButton
            v-if="nodeStyle.slots.length > 0"
            size="xs"
            :variant="slotSimOpen || overrideCount > 0 ? 'soft' : 'outline'"
            :intent="slotSimOpen || overrideCount > 0 ? 'primary' : 'neutral'"
            icon="settings-2"
            data-test="studio-slot-sim-toggle"
            @click="slotSimOpen = !slotSimOpen"
          >
            {{ overrideCount > 0 ? `按槽模拟 (${overrideCount})` : '按槽模拟' }}
          </DtButton>
        </div>
        <div class="t2sb-mini" title="实际尺寸缩略预览">
          <span
            v-for="shot in shots"
            :key="`mini-${shot.node.id}`"
            class="t2sb-mini-fit"
            :style="twin2dPreviewFit(MINI_BOX, shot.size, 1)"
          >
            <Twin2dNodeBox
              :node="shot.node"
              :node-style="nodeStyle"
              :status="statusOverride"
              :states="states"
              :slot-values="shot.slots"
              :read-slot="shot.readSlot"
              :track-hover="false"
            />
          </span>
          <span class="t2sb-mini-cap">
            <DtIcon name="scan-eye" :size="10" />
            1:1
          </span>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped lang="scss">
.t2sb-root {
  position: relative;
  z-index: 15;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 6px 12px 10px;
}

.t2sb-dock {
  align-self: center;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 4px 6px;
  border: 1px solid var(--border-default);
  border-radius: var(--radius-md);
  background: var(--surface-overlay);
}

.t2sb-sep {
  width: 1px;
  height: 16px;
  margin: 0 3px;
  background: var(--border-subtle);
}

.t2sb-sim-wrap {
  position: relative;
}

.t2sb-sim {
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  gap: 8px;
  padding: 5px 8px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  background: var(--surface-panel);
}

.t2sb-controls {
  display: flex;
  flex: 1;
  min-width: 0;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.t2sb-states {
  display: flex;
  flex-wrap: nowrap;
  gap: 2px;
}

.t2sb-status {
  width: 112px;
}

.t2sb-sample {
  width: 72px;
}

.t2sb-mini {
  position: relative;
  flex: none;
  width: 74px;
  height: 44px;
  overflow: hidden;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  background: var(--surface-sunken);
  pointer-events: none;
}

.t2sb-mini-fit {
  position: absolute;
  top: 50%;
  left: 50%;
}

.t2sb-mini-cap {
  position: absolute;
  right: 2px;
  bottom: 1px;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 0 3px;
  border-radius: var(--radius-sm);
  background: var(--surface-overlay);
  color: var(--text-disabled);
  font-size: 9px;
}
</style>
