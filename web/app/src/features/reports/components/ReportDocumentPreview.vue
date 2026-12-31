<script setup lang="ts">
/** @fileoverview 报告文档预览组件，支持原生图表原位呈现与单图表异常降级。 */
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { DtSpinner } from '@dt/ui'
import DocumentPreviewDocx from '@/components/documents/DocumentPreviewDocx.vue'
import { useRacedFetch } from '@/composables/useRacedFetch'
import {
  locateWordCharts,
  prepareInlineWordCharts,
  type ReportPreviewDocument,
} from '../scripts/inlineWordCharts'
import ReportChart from './ReportChart.vue'

const props = withDefaults(
  defineProps<{
    blob: Blob
    fitWidth?: boolean
    watermarkText?: string
  }>(),
  { fitWidth: false, watermarkText: '' },
)

const document = shallowRef<ReportPreviewDocument | null>(null)
const anchors = shallowRef<ReturnType<typeof locateWordCharts>>([])
const failure = ref('')
const loading = ref(false)
const raced = useRacedFetch()

const effectiveWatermark = computed(
  () => props.watermarkText.trim() || document.value?.watermarkText || '',
)

/**
 * 将未知错误转换为可读的预览失败提示。
 * @param error 捕获的错误对象
 */
function describeError(error: unknown): string {
  return error instanceof Error ? error.message : '报告无法预览，请下载原件'
}

watch(
  () => props.blob,
  async (blob) => {
    anchors.value = []
    document.value = null
    failure.value = ''
    loading.value = true
    await raced.run(() => prepareInlineWordCharts(blob), {
      ok: (value) => {
        document.value = value
      },
      fail: (error) => {
        failure.value = describeError(error)
      },
      settled: () => {
        loading.value = false
      },
    })
  },
  { immediate: true },
)

/**
 * 在正文渲染完成后定位图表挂载点。
 * @param host 文档正文容器
 */
function rendered(host: HTMLElement): void {
  try {
    anchors.value = locateWordCharts(host, document.value?.charts ?? [])
  } catch (error) {
    failure.value = describeError(error)
  }
}

onBeforeUnmount(raced.cancel)
</script>

<template>
  <div class="report-document">
    <p v-if="failure" class="report-document__alert" role="alert">
      {{ failure }}
    </p>
    <DocumentPreviewDocx
      v-else-if="document"
      :blob="document.blob"
      :fit-width="props.fitWidth"
      :watermark-text="effectiveWatermark"
      @rendered="rendered"
    />
    <DtSpinner v-else-if="loading" />
    <Teleport
      v-for="anchor in anchors"
      :key="anchor.chart.marker"
      :to="anchor.target"
    >
      <ReportChart
        v-if="anchor.chart.node"
        :node="anchor.chart.node"
        paper
        show-title
        :style="{ height: '100%' }"
      />
      <div
        v-else
        class="report-document__chart-fallback"
        role="img"
        aria-label="图表预览降级提示"
      >
        {{
          anchor.chart.error || '该图表暂不支持在线预览，请下载 Word 原件查看'
        }}
      </div>
    </Teleport>
  </div>
</template>

<style scoped lang="scss">
.report-document {
  display: flex;
  min-height: 0;
  flex: 1;
  flex-direction: column;
}
.report-document__alert {
  margin: auto;
  padding: 12px;
  color: var(--state-danger);
  font-size: 13px;
}
.report-document__chart-fallback {
  display: flex;
  height: 100%;
  width: 100%;
  align-items: center;
  justify-content: center;
  padding: 12px;
  border: 1px dashed var(--border-strong);
  border-radius: var(--radius-sm);
  background: var(--surface-base);
  color: var(--text-secondary);
  font-size: 12px;
  text-align: center;
}
</style>
