<script setup lang="ts">
/**
 * @fileoverview 部件状态染色配置组件，支持开关染色、切换取色方式、编辑档位或渐变以及设置回落色。
 */
import {
  TWIN_TINT_MODES,
  type TwinPartTint,
  type TwinTintGradient,
  type TwinTintMode,
  type TwinTintStop,
} from '@dt/twin-config'
import {
  DtButton,
  DtColorInput,
  DtEmpty,
  DtField,
  DtNotice,
  DtNumberInput,
  DtSegmented,
  DtSwitch,
} from '@dt/ui'
import { computed } from 'vue'

import { blankTintStop, newTintRule } from '../../scripts/partTintOps'
import TintStopRow from './TintStopRow.vue'

const props = defineProps<{
  modelValue: TwinPartTint | null
  /** 当前部件是否已绑定状态点位。 */
  bound: boolean
}>()

const emit = defineEmits<{ 'update:modelValue': [TwinPartTint | null] }>()

// 常用语义色板
const SWATCHES = [
  '--state-success',
  '--state-warning',
  '--state-danger',
  '--accent-primary',
] as const

// 取色方式文案映射
const MODE_LABELS: Readonly<Record<TwinTintMode, string>> = {
  stops: '按档取色',
  gradient: '区间渐变',
}

const modeOptions = TWIN_TINT_MODES.map((value) => ({
  value,
  label: MODE_LABELS[value],
}))

const tint = computed(() => props.modelValue)

/**
 * 更新部件状态染色配置的局部字段。
 * @param patch 需要合并的染色配置字段
 */
function write(patch: Partial<TwinPartTint>): void {
  if (tint.value === null) return
  emit('update:modelValue', { ...tint.value, ...patch })
}

/**
 * 启用或关闭部件状态染色。
 * @param on 是否启用染色
 */
function toggle(on: boolean): void {
  emit('update:modelValue', on ? newTintRule() : null)
}

/**
 * 切换取色方式。
 * @param next 选中的取色方式标识
 */
function writeMode(next: string): void {
  const mode = TWIN_TINT_MODES.find((item) => item === next)
  if (mode !== undefined) write({ mode })
}

/**
 * 更新区间渐变配置的局部字段。
 * @param patch 需要合并的渐变配置字段
 */
function writeGradient(patch: Partial<TwinTintGradient>): void {
  if (tint.value === null) return
  write({ gradient: { ...tint.value.gradient, ...patch } })
}

/**
 * 替换状态染色档位列表。
 * @param stops 新的档位列表
 */
function writeStops(stops: TwinTintStop[]): void {
  write({ stops })
}

/**
 * 更新指定下标的染色档位。
 * @param index 目标档位下标
 * @param next 新的档位配置
 */
function patchStop(index: number, next: TwinTintStop): void {
  if (tint.value === null) return
  writeStops(tint.value.stops.map((stop, at) => (at === index ? next : stop)))
}

/** 追加一条空白染色档位。 */
function addStop(): void {
  if (tint.value === null) return
  writeStops([...tint.value.stops, blankTintStop(tint.value.stops)])
}

/**
 * 删除指定下标的染色档位。
 * @param index 待删除档位的下标
 */
function removeStop(index: number): void {
  if (tint.value === null) return
  writeStops(tint.value.stops.filter((_, at) => at !== index))
}

/**
 * 上下移动指定下标的染色档位。
 * @param index 当前下标
 * @param delta 移动偏移量（-1 上移，1 下移）
 */
function moveStop(index: number, delta: number): void {
  if (tint.value === null) return
  const next = [...tint.value.stops]
  const moved = next[index]
  const to = index + delta
  if (to < 0 || to >= next.length || moved === undefined) return
  next.splice(index, 1)
  next.splice(to, 0, moved)
  writeStops(next)
}
</script>

<template>
  <div class="flex flex-col gap-3">
    <div class="flex items-center justify-between gap-2">
      <span class="text-xs text-text-secondary">按点位取色</span>
      <DtSwitch
        :model-value="tint !== null"
        aria-label="按点位取色"
        size="sm"
        @update:model-value="toggle"
      />
    </div>

    <template v-if="tint !== null">
      <DtNotice v-if="!bound" intent="warning" icon="alert-triangle">
        尚未绑定状态点位，请在右侧「绑定」中选择点位；绑定前使用回落色。
      </DtNotice>

      <DtSegmented
        :model-value="tint.mode"
        :options="modeOptions"
        aria-label="取色方式"
        size="sm"
        @update:model-value="writeMode"
      />

      <template v-if="tint.mode === 'stops'">
        <p class="text-xs text-text-disabled">
          按列表顺序应用首条匹配规则。匹配区间包含下界，不包含上界。
        </p>
        <TintStopRow
          v-for="(stop, index) in tint.stops"
          :key="stop.id"
          :model-value="stop"
          :index="index"
          :total="tint.stops.length"
          :swatches="SWATCHES"
          @update:model-value="patchStop(index, $event)"
          @move="moveStop(index, $event)"
          @remove="removeStop(index)"
        />
        <DtEmpty
          v-if="tint.stops.length === 0"
          size="inline"
          title="尚未配置档位，将使用回落色。"
        />
        <DtButton variant="soft" size="sm" icon="plus" block @click="addStop">
          添加档位
        </DtButton>
      </template>

      <template v-else>
        <div class="flex items-center gap-1.5">
          <DtField class="min-w-0 flex-1" label="区间下端" size="sm">
            <DtNumberInput
              :model-value="tint.gradient.min"
              aria-label="区间下端"
              size="sm"
              :steppers="false"
              @update:model-value="writeGradient({ min: $event ?? 0 })"
            />
          </DtField>
          <DtField class="min-w-0 flex-1" label="区间上端" size="sm">
            <DtNumberInput
              :model-value="tint.gradient.max"
              aria-label="区间上端"
              size="sm"
              :steppers="false"
              @update:model-value="writeGradient({ max: $event ?? 0 })"
            />
          </DtField>
        </div>
        <DtColorInput
          :model-value="tint.gradient.from"
          label="下端色"
          size="sm"
          :swatches="SWATCHES"
          @update:model-value="writeGradient({ from: $event })"
        />
        <DtColorInput
          :model-value="tint.gradient.to"
          label="上端色"
          size="sm"
          :swatches="SWATCHES"
          @update:model-value="writeGradient({ to: $event })"
        />
        <p class="text-xs text-text-disabled">
          数值超出范围时使用最近的边界颜色。上下限相等时，使用下限颜色。
        </p>
      </template>

      <DtColorInput
        :model-value="tint.fallback"
        label="回落色"
        size="sm"
        placeholder="留空 = 退回常态色"
        :swatches="SWATCHES"
        hint="规则未匹配、点位离线或读数非数值时使用该颜色。"
        @update:model-value="write({ fallback: $event })"
      />
    </template>

    <p v-else class="text-xs text-text-disabled">
      关闭后，该部件停止取数，绑定页也将隐藏相应配置。
    </p>
  </div>
</template>
