<script setup lang="ts">
/**
 * @fileoverview 导入的第一步：选一份导出的 JSON。
 *
 * ⚠ 单独一步而不是直接弹导入确认框：确认框要摆出包里的名字、尺寸与节点数，
 * 没有包的时候它只能渲染一个空壳，而空壳看起来就像「导入功能坏了」。
 */
import { DtButton, DtFilePicker, DtModal, DtNotice } from '@dt/ui'

defineProps<{ open: boolean }>()

const emit = defineEmits<{
  'update:open': [open: boolean]
  pick: [file: File]
}>()

function onSelect(files: File[]): void {
  const file = files[0]
  if (file !== undefined) emit('pick', file)
}
</script>

<template>
  <DtModal
    :model-value="open"
    title="导入大屏"
    description="选择导出的大屏 JSON 文件，读取后可新建大屏或覆盖已有大屏。"
    width="30rem"
    @update:model-value="emit('update:open', $event)"
  >
    <div class="flex flex-col gap-3">
      <DtNotice icon="upload">
        仅支持本系统导出的大屏包。下一步可核对联动节点并选择导入方式。
      </DtNotice>
      <DtFilePicker
        accept="application/json,.json"
        label="选择导出文件"
        @select="onSelect"
      />
    </div>
    <template #footer>
      <DtButton
        variant="ghost"
        intent="neutral"
        @click="emit('update:open', false)"
      >
        取消
      </DtButton>
    </template>
  </DtModal>
</template>
