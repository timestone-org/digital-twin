<script setup lang="ts">
/** @fileoverview 大屏中的最新成功报告：只读预览、自适应缩放、生成时图表与审计下载。 */
import { computed, defineAsyncComponent, ref } from 'vue'
import { useRoute } from 'vue-router'
import { DtButton, DtDisclosure, DtNotice, DtSpinner, useToast } from '@dt/ui'
import { PERMISSION_CODES } from '@dt/contracts'
import { downloadReport } from '@/api/reports'
import { describeError } from '@/composables/useAsyncList'
import { useAuthStore } from '@/stores/auth'
import { formatDateTime } from '@/utils/datetime'
import { downloadBytes, toFileName } from '@/utils/downloadJson'
import type { ReportLatestOrder } from './scripts/latestReport'
import { useLatestReport } from './scripts/useLatestReport'

const props = withDefaults(
  defineProps<{
    templateCode: string
    refreshSeconds: number
    orderBy?: ReportLatestOrder
    fitWidth?: boolean
  }>(),
  { orderBy: 'period', fitWidth: true },
)

const route = useRoute()
const auth = useAuthStore()
const toast = useToast()

// ⚠ 公开大屏路由使用 meta.anonymous === true 且 name === 'public-dashboard'（兼容旧测 meta.public）。
const isPublicRoute = computed(
  () =>
    route.meta.anonymous === true ||
    route.meta.public === true ||
    route.name === 'public-dashboard',
)
const isEditorRoute = computed(() => route.name === 'dashboard-editor')
const allowed = computed(
  () => !isPublicRoute.value && auth.can([PERMISSION_CODES.reportView]),
)
const canDownload = computed(
  () => !isPublicRoute.value && auth.can([PERMISSION_CODES.reportRender]),
)

const state = useLatestReport(
  () => props.templateCode,
  () => props.refreshSeconds,
  () => allowed.value,
  () => props.orderBy,
  () => !isEditorRoute.value,
)

const DocxPreview = defineAsyncComponent(
  () => import('./components/ReportDocumentPreview.vue'),
)

const current = state.document
const downloading = ref(false)
const created = computed(() =>
  current.value
    ? formatDateTime(
        current.value.record.finished_at ?? current.value.record.created_at,
      )
    : '',
)
const titleLine = computed(() =>
  current.value
    ? `${current.value.name} · ${current.value.record.period} · ${created.value}`
    : '最新成功报告',
)

async function download(): Promise<void> {
  if (!current.value || !canDownload.value || downloading.value) return
  downloading.value = true
  try {
    const blob = await downloadReport(current.value.record.id)
    downloadBytes(
      blob,
      `${toFileName(current.value.name)}-${current.value.record.period}.docx`,
    )
  } catch (caught) {
    toast.error(describeError(caught))
  } finally {
    downloading.value = false
  }
}
</script>

<template>
  <div class="report-host">
    <DtNotice v-if="!allowed" intent="info">
      <p>
        {{
          isPublicRoute
            ? '公开大屏不展示私有报告，请登录后在受保护大屏中查看。'
            : '查看报告需要登录并具备报告查看权限（report:view）；公开大屏不展示私有报告。'
        }}
      </p>
    </DtNotice>
    <template v-else>
      <div class="report-host__toolbar">
        <p class="report-host__title" :title="titleLine">
          {{ titleLine }}
        </p>
        <DtButton
          size="sm"
          variant="ghost"
          :loading="state.loading.value"
          @click="state.reload()"
          ><span>刷新</span></DtButton
        >
        <DtButton
          v-if="current && canDownload"
          size="sm"
          :loading="downloading"
          @click="download"
          ><span>下载 Word</span></DtButton
        >
      </div>
      <DtNotice v-if="state.error.value" intent="danger">
        <p>
          {{ state.error.value
          }}{{ current ? '；以下保留上次成功读取的报告。' : '' }}
        </p>
      </DtNotice>
      <DtSpinner v-if="state.loading.value && !current" />
      <p v-else-if="!current && !state.error.value" class="report-host__empty">
        暂无成功生成的报告
      </p>
      <div v-if="current" class="report-host__body">
        <DtDisclosure
          v-if="current.warnings.length"
          class="report-host__warnings"
          :default-open="false"
          :title="`报告提示（${current.warnings.length}）`"
        >
          <p v-for="warning in current.warnings" :key="warning">
            {{ warning }}
          </p>
        </DtDisclosure>
        <DocxPreview
          :key="current.record.id"
          class="report-host__doc"
          :blob="current.blob"
          :fit-width="props.fitWidth"
          :watermark-text="current.watermarkText ?? ''"
        />
      </div>
    </template>
  </div>
</template>

<style scoped lang="scss">
.report-host {
  display: flex;
  height: 100%;
  min-height: 0;
  flex-direction: column;
  color: var(--text-primary);
}
.report-host__toolbar {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  font-size: 13px;
  border-bottom: 1px solid var(--border-subtle);
}
.report-host__title {
  min-width: 0;
  flex: 1;
  margin: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.report-host__body {
  display: flex;
  min-height: 0;
  flex: 1;
  flex-direction: column;
  overflow: hidden;
}
.report-host__warnings {
  flex-shrink: 0;
  padding: 6px 10px;
  border-bottom: 1px solid var(--border-subtle);
}
.report-host__doc {
  display: flex;
  min-height: 0;
  flex: 1;
  flex-direction: column;
}
.report-host__empty {
  margin: auto;
  color: var(--text-secondary);
}
</style>
