<script setup lang="ts">
/** @fileoverview 多层阴影编辑表单，支持阴影层的增删、排序以及偏移、模糊、扩散与颜色设置。 */
import { DtButton, DtCheckbox, DtNumberInput } from '@dt/ui'
import type { Twin2dShadow } from '@dt/twin2d'

import { TWIN_2D_PX_RANGE } from '../../scripts/inspectorFields'
import { freshTwin2dId, orderList } from '../../scripts/nodeOps'
import ColorField from './ColorField.vue'

const props = defineProps<{
  modelValue: readonly Twin2dShadow[]
  /** 空列表时的提示说明。 */
  hint?: string
}>()

const emit = defineEmits<{
  'update:modelValue': [readonly Twin2dShadow[]]
  blur: []
}>()

const ROW_PREFIX = 'shadow' // 新建阴影层 ID 前缀

const INHERITED_COLOR = 'currentColor' // 默认继承当前前景色

// 新建阴影层默认配置
const NEW_SHADOW: Omit<Twin2dShadow, 'id'> = Object.freeze({
  inset: false,
  x: 0,
  y: 2,
  blur: 6,
  spread: 0,
  color: INHERITED_COLOR,
})

const BLUR_RANGE = { min: 0, step: 1 } // 模糊半径最小值与步长

/**
 * 输出更新后的阴影列表。
 * @param next 新阴影列表
 */
function write(next: readonly Twin2dShadow[]): void {
  emit('update:modelValue', next)
}

/**
 * 更新指定阴影层的字段。
 * @param id 阴影层 ID
 * @param patch 待更新的字段
 */
function patchRow(id: string, patch: Partial<Twin2dShadow>): void {
  write(
    props.modelValue.map((row) => (row.id === id ? { ...row, ...patch } : row)),
  )
}

/** 新增一层默认阴影。 */
function addRow(): void {
  const taken = new Set(props.modelValue.map((row) => row.id))
  write([
    ...props.modelValue,
    { ...NEW_SHADOW, id: freshTwin2dId(ROW_PREFIX, taken) },
  ])
}

/**
 * 删除指定阴影层。
 * @param id 阴影层 ID
 */
function removeRow(id: string): void {
  write(props.modelValue.filter((row) => row.id !== id))
}

/**
 * 调整指定阴影层的顺序。
 * @param id 阴影层 ID
 * @param up 是否向前移动
 */
function moveRow(id: string, up: boolean): void {
  write(orderList(props.modelValue, [id], up ? 'backward' : 'forward'))
}
</script>

<template>
  <div class="flex flex-col gap-1.5" @focusout="emit('blur')">
    <p
      v-if="modelValue.length === 0 && hint"
      class="text-xs text-text-disabled"
    >
      {{ hint }}
    </p>

    <div
      v-for="(row, index) in modelValue"
      :key="row.id"
      class="flex flex-col gap-1.5 rounded border border-border-subtle bg-surface-sunken p-2"
      :data-test="`shadow-row-${row.id}`"
    >
      <div class="flex items-center gap-1">
        <span class="min-w-0 flex-1 truncate text-xs text-text-secondary">
          第 {{ index + 1 }} 层
        </span>
        <DtButton
          size="xs"
          variant="ghost"
          intent="neutral"
          icon="arrow-up"
          :disabled="index === 0"
          aria-label="上移这一层"
          title="上移这一层"
          :data-test="`shadow-up-${row.id}`"
          @click="moveRow(row.id, true)"
        />
        <DtButton
          size="xs"
          variant="ghost"
          intent="neutral"
          icon="arrow-down"
          :disabled="index === modelValue.length - 1"
          aria-label="下移这一层"
          title="下移这一层"
          :data-test="`shadow-down-${row.id}`"
          @click="moveRow(row.id, false)"
        />
        <DtButton
          size="xs"
          variant="ghost"
          intent="danger"
          icon="trash"
          aria-label="删除这一层"
          title="删除这一层"
          :data-test="`shadow-remove-${row.id}`"
          @click="removeRow(row.id)"
        />
      </div>

      <DtCheckbox
        :model-value="row.inset"
        label="内阴影"
        :data-test="`shadow-inset-${row.id}`"
        @update:model-value="patchRow(row.id, { inset: $event })"
      />

      <div class="grid grid-cols-2 gap-1.5">
        <DtNumberInput
          :model-value="row.x"
          :range="TWIN_2D_PX_RANGE"
          label="横偏移"
          unit="px"
          size="sm"
          :steppers="false"
          :data-test="`shadow-x-${row.id}`"
          @update:model-value="patchRow(row.id, { x: $event ?? 0 })"
        />
        <DtNumberInput
          :model-value="row.y"
          :range="TWIN_2D_PX_RANGE"
          label="纵偏移"
          unit="px"
          size="sm"
          :steppers="false"
          :data-test="`shadow-y-${row.id}`"
          @update:model-value="patchRow(row.id, { y: $event ?? 0 })"
        />
        <DtNumberInput
          :model-value="row.blur"
          :range="BLUR_RANGE"
          label="模糊"
          unit="px"
          size="sm"
          :steppers="false"
          :data-test="`shadow-blur-${row.id}`"
          @update:model-value="patchRow(row.id, { blur: $event ?? 0 })"
        />
        <DtNumberInput
          :model-value="row.spread"
          :range="TWIN_2D_PX_RANGE"
          label="扩散"
          unit="px"
          size="sm"
          :steppers="false"
          :data-test="`shadow-spread-${row.id}`"
          @update:model-value="patchRow(row.id, { spread: $event ?? 0 })"
        />
      </div>

      <ColorField
        :model-value="row.color"
        :fallback="INHERITED_COLOR"
        label="颜色"
        @update:model-value="patchRow(row.id, { color: $event })"
      />
    </div>

    <DtButton
      size="sm"
      variant="soft"
      intent="neutral"
      icon="plus"
      block
      data-test="shadow-add"
      @click="addRow"
    >
      新增一层阴影
    </DtButton>
  </div>
</template>
