<script setup lang="ts">
/** @fileoverview 文件选择组件，提供默认触发按钮与自定义触发插槽。 */
import { ref } from 'vue'
import { DT_CONTROL_DEFAULT_SIZE } from '@dt/contracts'
import type { DtSize } from '@dt/contracts'
import DtButton from '../DtButton/DtButton.vue'

const props = withDefaults(
  defineProps<{
    /** 缺省触发按钮文案。 */
    label?: string | undefined
    accept?: string | undefined
    multiple?: boolean | undefined
    directory?: boolean | undefined
    size?: DtSize | undefined
    disabled?: boolean | undefined
  }>(),
  {
    label: '选择文件',
    multiple: false,
    size: DT_CONTROL_DEFAULT_SIZE,
    disabled: false,
  },
)

const emit = defineEmits<{ select: [files: File[]] }>()

const inputEl = ref<HTMLInputElement | null>(null)

/** 打开文件选择对话框。 */
function open(): void {
  if (props.disabled === true) return
  inputEl.value?.click()
}

/**
 * 处理文件选择变更并派发所选文件列表。
 * @param event 输入框变更事件
 */
function onChange(event: Event): void {
  const el = event.target as HTMLInputElement
  const files = [...(el.files ?? [])]
  el.value = ''
  if (files.length > 0) emit('select', files)
}

defineExpose({ open })
</script>

<template>
  <span class="dt-file-picker">
    <slot :open="open" :disabled="disabled">
      <DtButton
        variant="outline"
        intent="neutral"
        icon="upload"
        :size="size"
        :disabled="disabled"
        @click="open"
      >
        {{ label }}
      </DtButton>
    </slot>
    <input
      ref="inputEl"
      type="file"
      class="dt-file-picker__native"
      :accept="accept"
      :multiple="multiple || directory"
      :webkitdirectory="directory || undefined"
      :disabled="disabled"
      tabindex="-1"
      aria-hidden="true"
      @change="onChange"
    />
  </span>
</template>

<style scoped lang="scss">
.dt-file-picker {
  position: relative;
  display: inline-flex;

  &__native {
    position: absolute;
    width: 0;
    height: 0;
    padding: 0;
    border: 0;
    opacity: 0;
    pointer-events: none;
  }
}
</style>
