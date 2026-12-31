<script setup lang="ts">
/** @fileoverview 视点切换控件检查器，用于配置控件开关、展示形态、键盘切换与可见视点顺序。 */
import {
  TWIN_VIEWPOINT_MODES,
  type TwinCamera,
  type TwinViewpointMode,
  type TwinViewpointSwitcher,
} from '@dt/twin-config'
import {
  DtButton,
  DtCheckbox,
  DtEmpty,
  DtNumberInput,
  DtSegmented,
  DtSwitch,
} from '@dt/ui'
import type { DtNumberRange } from '@dt/contracts'
import { computed } from 'vue'

import InspectorSection from '../fields/InspectorSection.vue'

const props = defineProps<{
  modelValue: TwinViewpointSwitcher
  cameras: readonly TwinCamera[]
}>()

const emit = defineEmits<{ 'update:modelValue': [TwinViewpointSwitcher] }>()

// 切换控件形态显示文案
const MODE_LABELS: Readonly<Record<TwinViewpointMode, string>> = {
  buttons: '按钮组',
  dropdown: '下拉列表',
}

const modeOptions = TWIN_VIEWPOINT_MODES.map((value) => ({
  value,
  label: MODE_LABELS[value],
}))

// 选择框宽度允许范围
const DROPDOWN_WIDTH_RANGE: DtNumberRange = {
  min: 96,
  max: 480,
  step: 10,
  precision: 0,
}

// 下拉列表宽度允许范围
const MENU_WIDTH_RANGE: DtNumberRange = {
  min: 120,
  max: 560,
  step: 10,
  precision: 0,
}

/** 按配置顺序筛选出的有效视点列表。 */
const picked = computed(() =>
  props.modelValue.items
    .map((id) => props.cameras.find((camera) => camera.id === id))
    .filter((camera): camera is TwinCamera => camera !== undefined),
)

/** 指向已删除视点的无效标识数量。 */
const dangling = computed(
  () => props.modelValue.items.length - picked.value.length,
)

/** 按已选顺序和未选顺序合并后的展示行列表。 */
const rows = computed(() => {
  const pickedIds = new Set(picked.value.map((camera) => camera.id))
  const rest = props.cameras.filter((camera) => !pickedIds.has(camera.id))
  return [
    ...picked.value.map((camera, order) => ({ camera, order })),
    ...rest.map((camera) => ({ camera, order: -1 })),
  ]
})

const showAll = computed(() => props.modelValue.items.length === 0)

/**
 * 更新视点切换控件配置字段。
 * @param patch 待更新的控件字段
 */
function write(patch: Partial<TwinViewpointSwitcher>): void {
  emit('update:modelValue', { ...props.modelValue, ...patch })
}

/**
 * 切换控件展示形态。
 * @param next 选中的形态标识
 */
function writeMode(next: string): void {
  const mode = TWIN_VIEWPOINT_MODES.find((item) => item === next)
  if (mode !== undefined) write({ mode })
}

/**
 * 切换是否默认显示全部视点。
 * @param all 是否全部显示
 */
function toggleShowAll(all: boolean): void {
  write({ items: all ? [] : props.cameras.map((camera) => camera.id) })
}

/**
 * 切换指定视点是否在切换控件中显示。
 * @param id 视点标识
 * @param on 是否选中显示
 */
function toggleItem(id: string, on: boolean): void {
  const items = on
    ? [...props.modelValue.items, id]
    : props.modelValue.items.filter((item) => item !== id)
  write({ items })
}

/**
 * 调整已选视点在显示列表中的顺序，同时保留悬空引用。
 * @param order 当前在有效已选列表中的序号
 * @param delta 移动偏移量（-1 上移，1 下移）
 */
function move(order: number, delta: number): void {
  const items = [...props.modelValue.items]
  const liveIndexes = items
    .map((id, index) => ({ id, index }))
    .filter((entry) => props.cameras.some((camera) => camera.id === entry.id))
  const from = liveIndexes[order]
  const to = liveIndexes[order + delta]
  if (from === undefined || to === undefined) return
  items[from.index] = to.id
  items[to.index] = from.id
  write({ items })
}

/**
 * 获取视点的展示名称。
 * @param camera 目标视点配置
 */
function nameOf(camera: TwinCamera): string {
  return camera.name === '' ? '未命名视点' : camera.name
}
</script>

<template>
  <div class="flex flex-col">
    <InspectorSection title="视点切换">
      <DtSwitch
        :model-value="modelValue.enabled"
        label="大屏上显示切换控件"
        size="sm"
        @update:model-value="write({ enabled: $event })"
      />
      <template v-if="modelValue.enabled">
        <DtSegmented
          :model-value="modelValue.mode"
          :options="modeOptions"
          aria-label="控件形态"
          size="sm"
          block
          @update:model-value="writeMode"
        />
        <div
          v-if="modelValue.mode === 'dropdown'"
          class="grid grid-cols-2 gap-2"
        >
          <DtNumberInput
            :model-value="modelValue.dropdownWidth ?? undefined"
            :range="DROPDOWN_WIDTH_RANGE"
            label="选择框宽度"
            unit="px"
            size="sm"
            :steppers="false"
            placeholder="自动"
            @update:model-value="write({ dropdownWidth: $event ?? null })"
          />
          <DtNumberInput
            :model-value="modelValue.menuWidth ?? undefined"
            :range="MENU_WIDTH_RANGE"
            label="下拉列表宽度"
            unit="px"
            size="sm"
            :steppers="false"
            placeholder="自适应"
            @update:model-value="write({ menuWidth: $event ?? null })"
          />
        </div>
        <DtSwitch
          :model-value="modelValue.keyboard"
          label="启用键盘切换"
          size="sm"
          @update:model-value="write({ keyboard: $event })"
        />
      </template>
    </InspectorSection>

    <InspectorSection title="显示范围">
      <DtSwitch
        :model-value="showAll"
        label="全部显示（按视点列表的顺序）"
        size="sm"
        @update:model-value="toggleShowAll"
      />

      <p v-if="showAll" class="text-xs text-text-disabled">
        未指定视点时，按列表顺序显示全部视点。如需隐藏切换控件，请关闭上方的显示开关。
      </p>

      <template v-else>
        <DtEmpty
          v-if="cameras.length === 0"
          size="inline"
          title="尚未配置视点，请在大纲中新增。"
        />
        <ul v-else class="flex flex-col gap-1">
          <li
            v-for="row in rows"
            :key="row.camera.id"
            class="flex min-w-0 items-center gap-1.5 rounded-sm border border-border-subtle px-2 py-1"
          >
            <DtCheckbox
              :model-value="row.order >= 0"
              class="min-w-0 flex-1"
              @update:model-value="toggleItem(row.camera.id, $event)"
            >
              <span class="min-w-0 flex-1 truncate text-xs">
                {{ nameOf(row.camera) }}
              </span>
            </DtCheckbox>
            <DtButton
              variant="ghost"
              size="sm"
              icon="chevron-up"
              :disabled="row.order <= 0"
              :aria-label="`上移 ${nameOf(row.camera)}`"
              @click="move(row.order, -1)"
            />
            <DtButton
              variant="ghost"
              size="sm"
              icon="chevron-down"
              :disabled="row.order < 0 || row.order >= picked.length - 1"
              :aria-label="`下移 ${nameOf(row.camera)}`"
              @click="move(row.order, 1)"
            />
          </li>
        </ul>
        <p class="text-xs text-text-disabled">
          取消全部选择后，将恢复显示所有视点。
        </p>
      </template>

      <p v-if="dangling > 0" class="text-xs text-state-warning">
        所选列表中有 {{ dangling }} 个视点已删除，运行时将自动忽略。
      </p>
    </InspectorSection>
  </div>
</template>
