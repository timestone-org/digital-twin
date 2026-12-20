<script setup lang="ts">
/** @fileoverview 模板库弹窗，提供整屏模板浏览、按模板新建大屏及删除入口。 */
import { ref } from 'vue'
import { DtButton, DtModal } from '@dt/ui'
import type { DashboardTemplateSummary } from '@dt/contracts'

import TemplateGallery from './TemplateGallery.vue'

defineProps<{ open: boolean; canDelete: boolean }>()

const emit = defineEmits<{
  'update:open': [open: boolean]
  use: [template: DashboardTemplateSummary]
  delete: [template: DashboardTemplateSummary]
}>()

const gallery = ref<InstanceType<typeof TemplateGallery> | null>(null)

/** 重新加载模板列表。 */
function reload(): void {
  gallery.value?.reload()
}

defineExpose({ reload })
</script>

<template>
  <DtModal
    :model-value="open"
    title="模板库"
    :description="
      canDelete
        ? '选择模板即可创建大屏。可在卡片右上角删除模板。'
        : '选择模板即可创建大屏。'
    "
    width="52rem"
    @update:model-value="emit('update:open', $event)"
  >
    <TemplateGallery
      ref="gallery"
      :active="open"
      :deletable="canDelete"
      @select="emit('use', $event)"
      @delete="emit('delete', $event)"
    />

    <template #footer>
      <DtButton
        variant="ghost"
        intent="neutral"
        @click="emit('update:open', false)"
      >
        关闭
      </DtButton>
    </template>
  </DtModal>
</template>
