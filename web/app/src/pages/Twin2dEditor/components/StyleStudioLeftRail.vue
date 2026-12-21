<script setup lang="ts">
/**
 * @fileoverview 节点样式工作台左侧结构栏，提供图层、引脚、数据槽与变体的分组浏览、
 * 增删排序及与画布和检查器的选中联动。
 */
import type {
  Twin2dCondition,
  Twin2dConfig,
  Twin2dNodeStyle,
  Twin2dPort,
} from '@dt/twin2d'
import { DtButton, DtEmpty, DtIcon, DtSegmented } from '@dt/ui'
import { computed, ref } from 'vue'

import type { Twin2dOrderMove } from '../scripts/nodeOps'
import type { Twin2dStudioTarget } from '../scripts/styleStudioOps'
import PrimTree from './inspector/PrimTree.vue'

/** 左栏四个页签。 */
type Twin2dStudioTab = 'layers' | 'ports' | 'slots' | 'variants'

// 左侧结构栏页签选项
const TABS = [
  { value: 'layers', label: '图层' },
  { value: 'ports', label: '引脚' },
  { value: 'slots', label: '槽位' },
  { value: 'variants', label: '变体' },
] as const

const props = defineProps<{
  config: Twin2dConfig
  nodeStyle: Twin2dNodeStyle
  target: Twin2dStudioTarget
  selectedPrim: string
  recordingVariantId?: string
  patchedPrims?: ReadonlySet<string>
  lockedPrims?: ReadonlySet<string>
}>()

const emit = defineEmits<{
  change: [config: Twin2dConfig]
  pickTarget: [target: Twin2dStudioTarget]
  pickPrim: [primId: string]
  toggleLock: [primId: string]
  copyPrim: []
  pastePrim: []
  addPort: []
  startAddPortTool: []
  removePort: [portId: string]
  addSlot: []
  removeSlot: [slotKey: string]
  addVariant: []
  removeVariant: [variantId: string]
  moveVariant: [variantId: string, move: Twin2dOrderMove]
  recordVariant: [variantId: string]
}>()

const EMPTY_PATCHED: ReadonlySet<string> = new Set() // 空的已覆盖图元集合
const EMPTY_LOCKED: ReadonlySet<string> = new Set() // 空的已锁定图元集合
const patchedSet = computed(() => props.patchedPrims ?? EMPTY_PATCHED)
const lockedSet = computed(() => props.lockedPrims ?? EMPTY_LOCKED)
const activeRecId = computed(() => props.recordingVariantId ?? '')

const tab = ref<Twin2dStudioTab>('layers')

const isRoot = computed(() => props.target.kind === 'root')

/**
 * 切换左侧结构栏当前页签。
 * @param value 目标页签标识
 */
function setTab(value: string): void {
  const found = TABS.find((item) => item.value === value)
  if (found !== undefined) tab.value = found.value
}

/**
 * 生成引脚位置的简短文本摘要。
 * @param port 引脚定义
 */
function portMeta(port: Twin2dPort): string {
  return port.at.kind === 'perim'
    ? `t=${port.at.t}`
    : `${port.at.x},${port.at.y}`
}

/**
 * 生成变体触发条件的简短可读摘要。
 * @param cond 变体条件定义
 */
function conditionSummary(cond: Twin2dCondition): string {
  switch (cond.kind) {
    case 'state':
      return `交互态 ${cond.state}`
    case 'status':
      return `状态 ${cond.in.join('/') || '空'}`
    case 'tag':
      return `标签 ${cond.key || '?'}`
    case 'slot':
      return `槽位 ${cond.slot || '?'} ${cond.op}`
    case 'has':
      return `存在槽位 (${cond.slots.length})`
    case 'field':
      return `字段 ${cond.field}`
    case 'not':
      return `非(${conditionSummary(cond.of)})`
  }
}

defineExpose({ setTab })
</script>

<template>
  <aside
    class="flex h-full min-h-0 flex-col bg-surface-panel"
    aria-label="样式结构"
    data-test="style-studio-left"
  >
    <div class="shrink-0 border-b border-border-subtle p-2">
      <DtSegmented
        :model-value="tab"
        :options="TABS"
        size="sm"
        block
        variant="tabs"
        aria-label="样式结构切换"
        data-test="studio-left-tabs"
        @update:model-value="setTab"
      />
    </div>

    <div class="min-h-0 flex-1 overflow-y-auto p-2">
      <div v-if="tab === 'layers'" class="flex flex-col gap-2">
        <DtButton
          size="sm"
          :variant="isRoot ? 'soft' : 'ghost'"
          :intent="isRoot ? 'primary' : 'neutral'"
          icon="square"
          block
          data-test="studio-pick-root"
          @click="emit('pickTarget', { kind: 'root' })"
        >
          主框架（样式根属性）
        </DtButton>
        <PrimTree
          :config="config"
          :node-style="nodeStyle"
          :selected="selectedPrim"
          :patched-prims="patchedSet"
          :locked-prims="lockedSet"
          @change="emit('change', $event)"
          @pick="emit('pickPrim', $event)"
          @toggle-lock="emit('toggleLock', $event)"
          @copy="emit('copyPrim')"
          @paste="emit('pastePrim')"
        />
      </div>

      <div v-else-if="tab === 'ports'" class="flex flex-col gap-1.5">
        <DtEmpty
          v-if="nodeStyle.ports.length === 0"
          size="inline"
          icon="link"
          title="暂无引脚"
          hint="点击下方按钮，或在画布上点选轮廓直接添加引脚。"
          data-test="studio-ports-empty"
        />
        <div
          v-for="port in nodeStyle.ports"
          :key="port.id"
          class="flex items-center gap-1 rounded border px-1.5 py-1"
          :class="
            target.kind === 'port' && target.id === port.id
              ? 'border-accent-primary bg-accent-primary/10'
              : 'border-border-subtle bg-surface-sunken'
          "
          :data-test="`studio-port-row-${port.id}`"
        >
          <DtButton
            class="min-w-0 flex-1 justify-start"
            size="xs"
            variant="ghost"
            :intent="
              target.kind === 'port' && target.id === port.id
                ? 'primary'
                : 'neutral'
            "
            :data-test="`studio-port-pick-${port.id}`"
            @click="emit('pickTarget', { kind: 'port', id: port.id })"
          >
            <span class="truncate">{{ port.name || port.id }}</span>
            <span class="ml-auto text-3xs text-text-disabled">
              {{ portMeta(port) }}
            </span>
          </DtButton>
          <DtButton
            size="xs"
            variant="ghost"
            intent="danger"
            icon="trash"
            aria-label="删除引脚"
            :data-test="`studio-port-remove-${port.id}`"
            @click="emit('removePort', port.id)"
          />
        </div>
        <div class="grid grid-cols-2 gap-1 pt-1">
          <DtButton
            size="xs"
            variant="soft"
            intent="primary"
            icon="plus"
            data-test="studio-port-add"
            @click="emit('addPort')"
          >
            新增引脚
          </DtButton>
          <DtButton
            size="xs"
            variant="outline"
            intent="neutral"
            icon="link"
            data-test="studio-port-place"
            @click="emit('startAddPortTool')"
          >
            画布点选
          </DtButton>
        </div>
      </div>

      <div v-else-if="tab === 'slots'" class="flex flex-col gap-1.5">
        <DtEmpty
          v-if="nodeStyle.slots.length === 0"
          size="inline"
          icon="activity"
          title="暂无数据槽"
          hint="数据槽用于绑定实时点位或派生算式读数。"
          data-test="studio-slots-empty"
        />
        <div
          v-for="slot in nodeStyle.slots"
          :key="slot.key"
          class="flex items-center gap-1 rounded border px-1.5 py-1"
          :class="
            target.kind === 'slot' && target.key === slot.key
              ? 'border-accent-primary bg-accent-primary/10'
              : 'border-border-subtle bg-surface-sunken'
          "
          :data-test="`studio-slot-row-${slot.key}`"
        >
          <DtButton
            class="min-w-0 flex-1 justify-start"
            size="xs"
            variant="ghost"
            :intent="
              target.kind === 'slot' && target.key === slot.key
                ? 'primary'
                : 'neutral'
            "
            :data-test="`studio-slot-pick-${slot.key}`"
            @click="emit('pickTarget', { kind: 'slot', key: slot.key })"
          >
            <span class="truncate">{{ slot.label || slot.key }}</span>
            <span class="ml-auto text-3xs text-text-disabled">
              {{ slot.kind === 'derived' ? '派生' : '实时' }}
            </span>
          </DtButton>
          <DtButton
            size="xs"
            variant="ghost"
            intent="danger"
            icon="trash"
            aria-label="删除数据槽"
            :data-test="`studio-slot-remove-${slot.key}`"
            @click="emit('removeSlot', slot.key)"
          />
        </div>
        <DtButton
          class="mt-1"
          size="xs"
          variant="soft"
          intent="primary"
          icon="plus"
          block
          data-test="studio-slot-add"
          @click="emit('addSlot')"
        >
          新增数据槽
        </DtButton>
      </div>

      <div v-else class="flex flex-col gap-1.5">
        <DtEmpty
          v-if="nodeStyle.variants.length === 0"
          size="inline"
          icon="sparkles"
          title="暂无状态变体"
          hint="变体按顺序生效，可用于悬停高亮、报警变红等效果。"
          data-test="studio-variants-empty"
        />
        <div
          v-for="(variant, index) in nodeStyle.variants"
          :key="variant.id"
          class="flex items-center gap-1 rounded border px-1.5 py-1"
          :class="
            activeRecId === variant.id
              ? 'border-state-warning bg-state-warning/10'
              : target.kind === 'variant' && target.id === variant.id
                ? 'border-accent-primary bg-accent-primary/10'
                : 'border-border-subtle bg-surface-sunken'
          "
          :data-test="`studio-variant-row-${variant.id}`"
        >
          <DtButton
            class="min-w-0 flex-1 justify-start"
            size="xs"
            variant="ghost"
            :intent="
              activeRecId === variant.id
                ? 'warning'
                : target.kind === 'variant' && target.id === variant.id
                  ? 'primary'
                  : 'neutral'
            "
            :data-test="`studio-variant-pick-${variant.id}`"
            @click="emit('pickTarget', { kind: 'variant', id: variant.id })"
          >
            <DtIcon name="sparkles" :size="12" />
            <span class="truncate">
              #{{ index + 1 }} {{ conditionSummary(variant.when) }}
            </span>
          </DtButton>
          <DtButton
            size="xs"
            :variant="activeRecId === variant.id ? 'soft' : 'ghost'"
            :intent="activeRecId === variant.id ? 'warning' : 'neutral'"
            :icon="activeRecId === variant.id ? 'pause' : 'play'"
            :aria-label="
              activeRecId === variant.id ? '退出变体录制' : '进入所见即所得录制'
            "
            :title="
              activeRecId === variant.id
                ? '退出变体录制'
                : '所见即所得录制此变体'
            "
            :data-test="`studio-variant-record-${variant.id}`"
            @click="
              emit(
                'recordVariant',
                activeRecId === variant.id ? '' : variant.id,
              )
            "
          />
          <DtButton
            size="xs"
            variant="ghost"
            intent="neutral"
            icon="arrow-up"
            :disabled="index === 0"
            aria-label="上移变体"
            :data-test="`studio-variant-up-${variant.id}`"
            @click="emit('moveVariant', variant.id, 'backward')"
          />
          <DtButton
            size="xs"
            variant="ghost"
            intent="neutral"
            icon="arrow-down"
            :disabled="index >= nodeStyle.variants.length - 1"
            aria-label="下移变体"
            :data-test="`studio-variant-down-${variant.id}`"
            @click="emit('moveVariant', variant.id, 'forward')"
          />
          <DtButton
            size="xs"
            variant="ghost"
            intent="danger"
            icon="trash"
            aria-label="删除变体"
            :data-test="`studio-variant-remove-${variant.id}`"
            @click="emit('removeVariant', variant.id)"
          />
        </div>
        <DtButton
          class="mt-1"
          size="xs"
          variant="soft"
          intent="primary"
          icon="plus"
          block
          data-test="studio-variant-add"
          @click="emit('addVariant')"
        >
          新增状态变体
        </DtButton>
      </div>
    </div>
  </aside>
</template>
