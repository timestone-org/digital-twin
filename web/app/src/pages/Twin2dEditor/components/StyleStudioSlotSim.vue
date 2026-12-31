<script setup lang="ts">
/**
 * @fileoverview 节点样式工作台的按槽模拟抽屉，支持按数据槽调整数值、切换枚举或布尔值、
 * 置空测试并实时查看派生槽计算结果。
 */
import { formatSlotValue } from '@dt/twin2d'
import type { Twin2dSlot } from '@dt/twin2d'
import { DtButton, DtNumberInput, DtSelect } from '@dt/ui'
import { computed } from 'vue'

import { defaultSlotSimValue } from '../scripts/stylePreview'
import type { Twin2dPreviewShot } from '../scripts/stylePreview'

const DEFAULT_MAX = 120 // 数值模拟滑杆默认最大值
// 布尔槽模拟下拉选项
const BOOL_OPTIONS = [
  { value: '1', label: '1 · 开' },
  { value: '0', label: '0 · 关' },
]

const props = defineProps<{
  slots: readonly Twin2dSlot[]
  sample: number | null
  overrides: Readonly<Record<string, unknown>>
  shot: Twin2dPreviewShot | null
}>()

const emit = defineEmits<{
  'update:overrides': [next: Record<string, unknown>]
  close: []
}>()

const liveSlots = computed(() =>
  props.slots.filter((slot) => slot.kind !== 'derived'),
)
const derivedSlots = computed(() =>
  props.slots.filter((slot) => slot.kind === 'derived'),
)
const overrideCount = computed(() => Object.keys(props.overrides).length)

/**
 * 获取指定数据槽当前生效的模拟值。
 * @param slot 数据槽定义
 */
function currentValue(slot: Twin2dSlot): unknown {
  if (Object.hasOwn(props.overrides, slot.key)) {
    return props.overrides[slot.key] ?? null
  }
  return defaultSlotSimValue(slot, props.sample)
}

/**
 * 将指定数据槽当前模拟值转换为有限数值。
 * @param slot 数据槽定义
 */
function numericOf(slot: Twin2dSlot): number | undefined {
  const value = currentValue(slot)
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/**
 * 计算指定数值数据槽模拟滑杆的上限值。
 * @param slot 数据槽定义
 */
function sliderMaxOf(slot: Twin2dSlot): number {
  const value = numericOf(slot) ?? 0
  return value > DEFAULT_MAX ? Math.ceil(value / 20) * 20 : DEFAULT_MAX
}

/**
 * 生成指定数据槽枚举模拟下拉选项。
 * @param slot 数据槽定义
 */
function enumOptionsOf(slot: Twin2dSlot) {
  return Object.entries(slot.enumMap).map(([key, label]) => ({
    value: key,
    label: label ? `${key} · ${label}` : key,
  }))
}

/**
 * 判断数据槽是否配置了枚举映射。
 * @param slot 数据槽定义
 */
function hasEnum(slot: Twin2dSlot): boolean {
  return Object.keys(slot.enumMap).length > 0
}

/**
 * 写入指定数据槽的模拟覆盖值。
 * @param key 数据槽键名
 * @param value 模拟值
 */
function setSlotValue(key: string, value: unknown): void {
  emit('update:overrides', { ...props.overrides, [key]: value })
}

/**
 * 切换指定数据槽的置空模拟状态。
 * @param slot 数据槽定义
 */
function toggleNull(slot: Twin2dSlot): void {
  const isNull = currentValue(slot) === null
  if (!isNull) {
    setSlotValue(slot.key, null)
    return
  }
  const rest = Object.fromEntries(
    Object.entries(props.overrides).filter(([k]) => k !== slot.key),
  )
  emit('update:overrides', rest)
}

/**
 * 处理枚举或布尔模拟下拉选项变更。
 * @param slot 数据槽定义
 * @param raw 选中的原始字符串值
 */
function onEnumChange(slot: Twin2dSlot, raw: string): void {
  const asNum = Number(raw)
  setSlotValue(slot.key, Number.isFinite(asNum) && raw !== '' ? asNum : raw)
}

/**
 * 处理数值模拟滑杆输入事件。
 * @param slot 数据槽定义
 * @param event 输入事件对象
 */
function onRangeInput(slot: Twin2dSlot, event: Event): void {
  const input = event.target
  if (!(input instanceof HTMLInputElement)) return
  const next = Number(input.value)
  if (Number.isFinite(next)) setSlotValue(slot.key, next)
}

/**
 * 处理数值模拟输入框变更。
 * @param slot 数据槽定义
 * @param next 新的数值或空值
 */
function onNumberChange(slot: Twin2dSlot, next: number | undefined): void {
  setSlotValue(slot.key, next ?? null)
}

/**
 * 获取派生数据槽当前模拟读数的展示文本。
 * @param slot 派生数据槽定义
 */
function derivedText(slot: Twin2dSlot): string {
  const read = props.shot?.readSlot(slot.key)
  if (read === null || read === undefined) return slot.placeholder || '—'
  return formatSlotValue(read.value, read.slot)
}
</script>

<template>
  <div class="t2ss-panel" data-test="studio-slot-sim-panel">
    <div class="t2ss-head">
      <span class="t2ss-title">按槽模拟读数（实时联动派生槽与阈值变体）</span>
      <div class="flex items-center gap-1">
        <DtButton
          v-if="overrideCount > 0"
          size="xs"
          variant="ghost"
          intent="neutral"
          icon="refresh-cw"
          data-test="slot-sim-reset"
          @click="emit('update:overrides', {})"
        >
          全部重置
        </DtButton>
        <DtButton
          size="xs"
          variant="ghost"
          intent="neutral"
          icon="close"
          aria-label="收起按槽模拟"
          data-test="slot-sim-close"
          @click="emit('close')"
        />
      </div>
    </div>

    <div class="t2ss-grid">
      <div
        v-for="slot in liveSlots"
        :key="slot.key"
        class="t2ss-row"
        :data-test="`slot-sim-row-${slot.key}`"
      >
        <div class="t2ss-row-meta">
          <span class="t2ss-name" :title="slot.key">
            {{ slot.label || slot.key }}
          </span>
          <span v-if="slot.unit" class="t2ss-unit">{{ slot.unit }}</span>
          <DtButton
            class="ml-auto"
            size="xs"
            variant="ghost"
            :intent="currentValue(slot) === null ? 'warning' : 'neutral'"
            :data-test="`slot-sim-null-${slot.key}`"
            @click="toggleNull(slot)"
          >
            {{ currentValue(slot) === null ? '已置空' : '置空' }}
          </DtButton>
        </div>

        <DtSelect
          v-if="hasEnum(slot)"
          :model-value="String(currentValue(slot) ?? '')"
          :options="enumOptionsOf(slot)"
          size="sm"
          :disabled="currentValue(slot) === null"
          :aria-label="`${slot.label || slot.key} 模拟枚举`"
          :data-test="`slot-sim-select-${slot.key}`"
          @update:model-value="onEnumChange(slot, $event)"
        />
        <DtSelect
          v-else-if="slot.dataType === 'boolean'"
          :model-value="String(currentValue(slot) ?? '')"
          :options="BOOL_OPTIONS"
          size="sm"
          :disabled="currentValue(slot) === null"
          :aria-label="`${slot.label || slot.key} 模拟布尔`"
          :data-test="`slot-sim-bool-${slot.key}`"
          @update:model-value="onEnumChange(slot, $event)"
        />
        <div v-else class="t2ss-num">
          <input
            class="t2ss-range"
            type="range"
            min="0"
            :max="sliderMaxOf(slot)"
            step="1"
            :disabled="currentValue(slot) === null"
            :value="numericOf(slot) ?? 0"
            :aria-label="`${slot.label || slot.key} 滑杆`"
            :data-test="`slot-sim-range-${slot.key}`"
            @input="onRangeInput(slot, $event)"
          />
          <DtNumberInput
            class="t2ss-input"
            :model-value="numericOf(slot)"
            :range="{ step: 1 }"
            placeholder="空"
            size="sm"
            :steppers="false"
            :aria-label="`${slot.label || slot.key} 数值`"
            :data-test="`slot-sim-input-${slot.key}`"
            @update:model-value="onNumberChange(slot, $event)"
          />
        </div>
      </div>

      <div
        v-for="slot in derivedSlots"
        :key="slot.key"
        class="t2ss-row t2ss-row--derived"
        :data-test="`slot-sim-derived-${slot.key}`"
      >
        <div class="t2ss-row-meta">
          <span class="t2ss-name">{{ slot.label || slot.key }}</span>
          <span class="t2ss-unit">派生</span>
          <span class="t2ss-derived-val ml-auto">{{ derivedText(slot) }}</span>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped lang="scss">
.t2ss-panel {
  position: absolute;
  right: 0;
  bottom: calc(100% + 6px);
  left: 0;
  z-index: 25;
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 156px;
  padding: 6px 8px;
  border: 1px solid var(--border-default);
  border-radius: var(--radius-md);
  background: var(--surface-panel);
  backdrop-filter: blur(12px);
  box-shadow: var(--fx-shadow-menu);
}

.t2ss-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.t2ss-title {
  font-size: var(--font-size-caption);
  color: var(--text-secondary);
}

.t2ss-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(190px, 1fr));
  gap: 6px;
  overflow-y: auto;
}

.t2ss-row {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 4px 6px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  background: var(--surface-panel);
}

.t2ss-row--derived {
  justify-content: center;
  background: var(--surface-sunken);
}

.t2ss-row-meta {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
}

.t2ss-name {
  color: var(--text-primary);
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.t2ss-unit {
  flex-shrink: 0;
  white-space: nowrap;
  color: var(--text-disabled);
  font-size: 10px;
}

.t2ss-derived-val {
  flex-shrink: 0;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
  color: var(--accent-on-surface);
  font-weight: 500;
}

.t2ss-num {
  display: flex;
  align-items: center;
  gap: 6px;
}

.t2ss-range {
  flex: 1;
  min-width: 0;
  height: 4px;
  accent-color: var(--accent-primary);
  cursor: pointer;
}

.t2ss-input {
  width: 64px;
  flex-shrink: 0;
}
</style>
