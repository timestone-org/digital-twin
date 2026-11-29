<script setup lang="ts">
/** @fileoverview 读取经过鉴权的 PDF 原件并定位到引用页。 */
import { defineAsyncComponent, onMounted, onUnmounted, shallowRef } from 'vue'
import { DtModal, DtNotice, DtSpinner } from '@dt/ui'

import { readDocumentRaw } from '@/api/knowledge'
import { useRacedFetch } from '@/composables/useRacedFetch'

const props = defineProps<{ documentId: string; title: string; page: number }>()
const emit = defineEmits<{ close: [] }>()
const DocumentPreviewPdf = defineAsyncComponent({
  loader: () => import('@/components/documents/DocumentPreviewPdf.vue'),
  loadingComponent: DtSpinner,
})

const blob = shallowRef<Blob | null>(null)
const failure = shallowRef('')
const request = useRacedFetch()

onMounted(() => {
  void request.run((signal) => readDocumentRaw(props.documentId, signal), {
    ok: (received) => (blob.value = received),
    fail: (caught) => {
      failure.value =
        caught instanceof Error ? caught.message : 'PDF 原件取不回来'
    },
    settled: () => undefined,
  })
})
onUnmounted(() => request.cancel())
</script>

<template>
  <DtModal
    :model-value="true"
    :title="title"
    :description="`第 ${page} 页`"
    width="72rem"
    @update:model-value="emit('close')"
  >
    <div class="citation-pdf">
      <DtNotice v-if="failure !== ''" intent="danger">{{ failure }}</DtNotice>
      <DocumentPreviewPdf
        v-else-if="blob !== null"
        :blob="blob"
        :initial-page="page"
      />
      <DtSpinner v-else />
    </div>
  </DtModal>
</template>

<style scoped lang="scss">
.citation-pdf {
  display: flex;
  height: min(70vh, 52rem);
  flex-direction: column;
}
</style>
