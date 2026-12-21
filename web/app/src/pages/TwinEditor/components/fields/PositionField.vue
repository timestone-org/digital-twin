<script setup lang="ts">
/**
 * @fileoverview 三维位置输入组件，按当前坐标基准显示与编辑世界坐标，并在原点偏移时给出提示。
 */
import type { Vec3 } from '@dt/twin-config'
import { toFrameCoords, toWorldCoords } from '@dt/twin-config'
import { computed } from 'vue'

import {
  coordFrameZeroLabel,
  coordText,
  roundVec3,
  type TwinFrameView,
} from '../../scripts/coordFrame'
import Vec3Field from './Vec3Field.vue'

const props = defineProps<{
  /** 绑定的世界坐标值。 */
  modelValue: Vec3
  frame: TwinFrameView
}>()

const emit = defineEmits<{ 'update:modelValue': [Vec3] }>()

const shown = computed(() =>
  roundVec3(toFrameCoords(props.modelValue, props.frame.origin)),
)

/** 基准原点偏离世界原点时显示的说明文本。 */
const note = computed(() => {
  const origin = props.frame.origin
  if (origin[0] === 0 && origin[1] === 0 && origin[2] === 0) return ''
  return `${coordFrameZeroLabel(props.frame.mode)}；原点世界坐标 ${coordText(origin)}`
})

/**
 * 将当前基准坐标转换为世界坐标并发出更新。
 * @param next 当前坐标基准下的位置
 */
function write(next: Vec3): void {
  emit('update:modelValue', roundVec3(toWorldCoords(next, props.frame.origin)))
}
</script>

<template>
  <div class="flex flex-col gap-1">
    <Vec3Field :model-value="shown" @update:model-value="write" />
    <p v-if="note !== ''" class="text-xs text-text-disabled">{{ note }}</p>
  </div>
</template>
