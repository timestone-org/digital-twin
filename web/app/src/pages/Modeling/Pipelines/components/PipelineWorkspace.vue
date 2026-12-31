<script setup lang="ts">
/** @fileoverview 工作流管理的文件夹与列表分栏。 */
import { DtCard, DtResizableLayout, type ResizablePane } from '@dt/ui'
import { computed } from 'vue'

const props = defineProps<{ railVisible: boolean }>()

const foldersPane: ResizablePane = {
  id: 'folders',
  label: '文件夹',
  size: 16,
  minSize: 224,
}
const workflowsPane: ResizablePane = {
  id: 'workflows',
  label: '工作流列表',
  size: 84,
  minSize: 560,
}
const panes = computed(() =>
  props.railVisible ? [foldersPane, workflowsPane] : [workflowsPane],
)
</script>

<template>
  <DtResizableLayout
    storage-key="dt.modeling.pipeline-cards.layout"
    :stack-at="850"
    :panes="panes"
  >
    <template #folders><slot name="folders" /></template>
    <template #workflows>
      <DtCard
        aria-label="工作流列表"
        padding="sm"
        class="workflow-list-card flex min-h-0 min-w-0 flex-1 flex-col gap-3"
      >
        <slot />
      </DtCard>
    </template>
  </DtResizableLayout>
</template>
