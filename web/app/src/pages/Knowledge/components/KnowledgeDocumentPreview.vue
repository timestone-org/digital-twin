<script setup lang="ts">
/**
 * @fileoverview 文档原件预览弹窗：按文档格式加载并展示预览内容，支持原件下载与取消。
 */
import { computed, onUnmounted, ref, watch } from 'vue'
import { DtButton, DtModal, DtNotice, DtSpinner, DtIconButton } from '@dt/ui'

import { readDocumentPreview, readDocumentRaw } from '@/api/knowledge'
import type { KnowledgeDocument } from '@/api/knowledge'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { downloadBytes } from '@/utils/downloadJson'
import { formatSize } from '@/utils/filesize'
import { previewKindOf } from '../scripts/documentPreview'
import type { PreviewKind } from '../scripts/documentPreview'
import DocumentPreviewStage from './DocumentPreviewStage.vue'

// 需解码为文本展示的预览类型
const TEXTUAL: readonly PreviewKind[] = ['markdown', 'text', 'json', 'html']

const props = defineProps<{
  modelValue: boolean
  document: KnowledgeDocument | null
}>()

const emit = defineEmits<{ 'update:modelValue': [value: boolean] }>()

/** 已加载的文档预览结果。 */
interface Loaded {
  raw: Blob | null
  preview: Blob
  previewKind: PreviewKind
  /** 文本预览正文，非文本类型为空字符串。 */
  text: string
  isCompatibilityDocx: boolean
}

const loaded = ref<Loaded | null>(null)
const failure = ref('')
const downloadFailure = ref('')
const isLoading = ref(false)
const isSaving = ref(false)
const race = useRacedFetch()
const downloadRace = useRacedFetch()

const name = computed(() => props.document?.title ?? '')
const kind = computed(() => previewKindOf(name.value))
const subtitle = computed(() =>
  props.document === null ? '' : formatSize(props.document.sizeBytes),
)

/** 重置预览状态与错误信息。 */
function reset(): void {
  loaded.value = null
  failure.value = ''
  downloadFailure.value = ''
  isLoading.value = false
  isSaving.value = false
}

/**
 * 加载指定文档的预览数据。
 * @param documentId 目标文档标识
 * @param signal 请求中止信号
 * @param requestedKind 目标预览类型
 */
async function fetched(
  documentId: string,
  signal: AbortSignal,
  requestedKind: PreviewKind,
): Promise<Loaded> {
  if (requestedKind === 'none') {
    return {
      raw: null,
      preview: new Blob(),
      previewKind: 'none',
      text: '',
      isCompatibilityDocx: false,
    }
  }
  if (requestedKind !== 'docx') {
    const raw = await readDocumentRaw(documentId, signal)
    const text = TEXTUAL.includes(requestedKind) ? await raw.text() : ''
    return {
      raw,
      preview: raw,
      previewKind: requestedKind,
      text,
      isCompatibilityDocx: false,
    }
  }
  let preview: Blob
  try {
    preview = await readDocumentPreview(documentId, signal)
  } catch {
    preview = await readDocumentRaw(documentId, signal)
  }
  const previewKind = preview.type === 'application/pdf' ? 'pdf' : 'docx'
  return {
    raw: previewKind === 'docx' ? preview : null,
    preview,
    previewKind,
    text: '',
    isCompatibilityDocx: previewKind === 'docx',
  }
}

/**
 * 发起指定文档的预览加载。
 * @param documentId 目标文档标识
 */
function open(documentId: string): void {
  reset()
  isLoading.value = true
  const requestedKind = kind.value
  void race.run((signal) => fetched(documentId, signal, requestedKind), {
    ok: (got) => (loaded.value = got),
    fail: (caught) => (failure.value = messageOf(caught)),
    settled: () => (isLoading.value = false),
  })
}

/**
 * 提取异常中的可读错误信息。
 * @param caught 捕获的异常对象
 */
function messageOf(caught: unknown): string {
  return caught instanceof Error && caught.message !== ''
    ? caught.message
    : '原件下载失败'
}

/** 下载当前文档原件。 */
function save(): void {
  const current = loaded.value
  const documentId = props.document?.id ?? ''
  const filename = name.value
  if (current === null || documentId === '' || isSaving.value) return
  if (current.raw !== null) {
    downloadBytes(current.raw, filename)
    return
  }
  isSaving.value = true
  downloadFailure.value = ''
  void downloadRace.run((signal) => readDocumentRaw(documentId, signal), {
    ok: (raw) => {
      if (loaded.value === current) loaded.value = { ...current, raw }
      downloadBytes(raw, filename)
    },
    fail: (caught) => (downloadFailure.value = messageOf(caught)),
    settled: () => (isSaving.value = false),
  })
}

/** 取消进行中的原件下载。 */
function cancelDownload(): void {
  downloadRace.cancel()
  isSaving.value = false
}

watch(
  () => [props.modelValue, props.document?.id ?? ''] as const,
  ([isOpen, documentId]) => {
    race.cancel()
    cancelDownload()
    if (!isOpen || documentId === '') {
      reset()
      return
    }
    open(documentId)
  },
  { immediate: true },
)

onUnmounted(() => {
  race.cancel()
  downloadRace.cancel()
})
</script>

<template>
  <DtModal
    :model-value="props.modelValue"
    :title="name"
    :description="subtitle"
    width="72rem"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <div class="doc-preview">
      <DtSpinner v-if="isLoading" />
      <DtNotice v-else-if="failure !== ''" intent="danger">
        {{ failure }}
      </DtNotice>
      <DocumentPreviewStage
        v-else-if="loaded !== null"
        :blob="loaded.preview"
        :text="loaded.text"
        :kind="loaded.previewKind"
        :name="name"
      />
      <DtNotice
        v-if="loaded?.isCompatibilityDocx"
        class="mt-2"
        intent="warning"
      >
        当前是兼容预览，复杂图形可能显示不完整。文档处理完成后可重新打开，
        或下载原件用 Word 查看。
      </DtNotice>
      <DtNotice v-if="downloadFailure !== ''" class="mt-2" intent="danger">
        原件下载失败：{{ downloadFailure }}
      </DtNotice>
    </div>

    <template #footer>
      <DtIconButton
        variant="outline"
        :disabled="loaded === null"
        :loading="isSaving"
        intent="neutral"
        icon="download"
        label="下载原件"
        @click="save"
      />
      <DtButton v-if="isSaving" variant="ghost" @click="cancelDownload"
        >取消下载</DtButton
      >
      <DtButton variant="ghost" @click="emit('update:modelValue', false)">
        关闭
      </DtButton>
    </template>
  </DtModal>
</template>

<style scoped lang="scss">
.doc-preview {
  display: flex;
  height: min(70vh, 52rem);
  min-height: 18rem;
  flex-direction: column;
  align-items: stretch;
  justify-content: center;
}
</style>
