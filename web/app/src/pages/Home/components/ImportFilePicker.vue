<script setup lang="ts">
/** @fileoverview 大屏导入流程中的导出文件选择弹窗。 */

import { DtButton, DtFilePicker, DtModal, DtNotice } from '@dt/ui'

defineProps<{ open: boolean }>()

const emit = defineEmits<{
  'update:open': [open: boolean]
  pick: [file: File]
}>()

/**
 * 处理用户选中的导出文件。
 * @param files 选中的文件列表
 */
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
