<script setup lang="ts">
/** @fileoverview 知识库原件预览画布，按文件预览类型分发至对应渲染组件。 */
import { DtEmpty, DtSpinner } from '@dt/ui'
import { defineAsyncComponent } from 'vue'

import type { PreviewKind } from '../scripts/documentPreview'
import DocumentPreviewHtml from './DocumentPreviewHtml.vue'
import DocumentPreviewImage from './DocumentPreviewImage.vue'
import DocumentPreviewText from './DocumentPreviewText.vue'

const DocumentPreviewPdf = defineAsyncComponent({
  loader: () => import('@/components/documents/DocumentPreviewPdf.vue'),
  loadingComponent: DtSpinner,
})
const DocumentPreviewDocx = defineAsyncComponent({
  loader: () => import('@/components/documents/DocumentPreviewDocx.vue'),
  loadingComponent: DtSpinner,
})
const DocumentPreviewSheet = defineAsyncComponent({
  loader: () => import('./DocumentPreviewSheet.vue'),
  loadingComponent: DtSpinner,
})

const props = defineProps<{
  /** 原件二进制内容。 */
  blob: Blob
  /** 文本类原件内容，非文本类为空串。 */
  text: string
  kind: PreviewKind
  /** 原件文件名。 */
  name: string
}>()
</script>

<template>
  <div class="doc-stage">
    <DocumentPreviewPdf v-if="props.kind === 'pdf'" :blob="props.blob" />
    <DocumentPreviewDocx v-else-if="props.kind === 'docx'" :blob="props.blob" />
    <DocumentPreviewSheet
      v-else-if="props.kind === 'sheet'"
      :blob="props.blob"
    />
    <DocumentPreviewImage
      v-else-if="props.kind === 'image'"
      :blob="props.blob"
      :name="props.name"
    />
    <DocumentPreviewHtml
      v-else-if="props.kind === 'html'"
      :text="props.text"
      :name="props.name"
    />
    <DocumentPreviewText
      v-else-if="
        props.kind === 'markdown' ||
        props.kind === 'text' ||
        props.kind === 'json'
      "
      :text="props.text"
      :kind="props.kind"
    />
    <DtEmpty
      v-else
      icon="paperclip"
      title="当前格式不支持在线预览"
      hint="请下载原件后查看。预览限制不影响文档解析、分段和检索。"
    />
  </div>
</template>

<style scoped lang="scss">
.doc-stage {
  display: flex;
  min-height: 0;
  flex: 1;
  flex-direction: column;
  overflow: hidden;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
}
</style>
