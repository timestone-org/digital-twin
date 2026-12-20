<script setup lang="ts">
/** @fileoverview 批量导入点位弹窗，支持模板下载、文件上传预检与分批提交。 */
import { computed, ref, watch } from 'vue'
import type { CollectSource } from '@dt/contracts'
import { COLLECT_POINT_BATCH_MAX } from '@dt/contracts'
import {
  DtButton,
  DtFilePicker,
  DtIcon,
  DtModal,
  DtNotice,
  DtProgress,
  DtSwitch,
  DtTag,
  useToast,
} from '@dt/ui'

import { describeError } from '@/composables/useAsyncList'
import { protocolLabel } from '@/features/collect/protocols'
import { downloadCsv } from '@/utils/downloadJson'
import { CSV_COLUMNS, errorRowsToCsv, templateCsv } from '../scripts/pointCsv'
import { importCsvPoints, type CsvImportOutcome } from '../scripts/pointImport'
import {
  downloadPointsExportXlsx,
  downloadPointTemplateXlsx,
} from '../scripts/pointWorkbook'
import { useCsvPreflight } from '../scripts/useCsvPreflight'
import ImportPreviewSection from './ImportPreviewSection.vue'

const props = defineProps<{
  modelValue: boolean
  source: Pick<CollectSource, 'id' | 'protocol'>
}>()
const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  imported: []
}>()

// 允许上传的文件类型
const FILE_ACCEPT =
  '.xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

// 必填列显示名称
const REQUIRED_LABELS = CSV_COLUMNS.filter((column) => column.required)
  .map((column) => column.label)
  .join('、')

const {
  fileName,
  parsed,
  scanError,
  isSkippingExisting,
  isScanning,
  isReading,
  existingList,
  existingCount,
  goodCount,
  createCount,
  updateCount,
  skipCount,
  previewRows,
  errorRows,
  duplicated,
  conflicting,
  submittable,
  isBlocked,
  reset,
  clearFile,
  take,
  cancel,
} = useCsvPreflight(() => props.source.protocol)

const toast = useToast()
const busy = ref(false)
const isDragging = ref(false)
const downloadingXlsx = ref(false)
const exportingExisting = ref(false)
const progress = ref({ done: 0, total: 0 })
const outcome = ref<CsvImportOutcome | null>(null)
const isDirty = computed(() => fileName.value !== '' && outcome.value === null)

watch([() => props.modelValue, () => props.source.id], ([open]) => {
  if (!open) {
    cancel()
    isDragging.value = false
    return
  }
  outcome.value = null
  progress.value = { done: 0, total: 0 }
  void reset(props.source.id)
})

/**
 * 响应弹窗开关状态变更，提交中阻止关闭。
 * @param open 目标开关状态
 */
function handleModalUpdate(open: boolean): void {
  if (!open && busy.value) return
  emit('update:modelValue', open)
}

const batchCount = computed(() =>
  Math.ceil(submittable.value.length / COLLECT_POINT_BATCH_MAX),
)

const percent = computed(() =>
  progress.value.total === 0
    ? 0
    : Math.round((progress.value.done / progress.value.total) * 100),
)

/**
 * 选择待导入文件并触发预检。
 * @param files 选中的文件列表
 */
async function onSelect(files: File[]): Promise<void> {
  const file = files[0]
  if (file === undefined) return
  outcome.value = null
  await take(file)
}

/**
 * 处理文件拖拽离开事件并更新拖拽态。
 * @param event 拖拽离开事件
 */
function onDragLeave(event: DragEvent): void {
  const current = event.currentTarget
  const related = event.relatedTarget
  if (
    current instanceof HTMLElement &&
    related instanceof Node &&
    current.contains(related)
  )
    return
  isDragging.value = false
}

/**
 * 处理文件拖放事件并开始解析首个文件。
 * @param event 拖放事件
 */
function onDrop(event: DragEvent): void {
  isDragging.value = false
  if (busy.value || isReading.value) return
  const file = event.dataTransfer?.files?.[0]
  if (file !== undefined) void onSelect([file])
}

/** 清空已选文件与当前导入结果。 */
function handleClearFile(): void {
  outcome.value = null
  clearFile()
}

/** 下载当前协议的 Excel 导入模板。 */
async function downloadExcelTemplate(): Promise<void> {
  if (downloadingXlsx.value) return
  downloadingXlsx.value = true
  try {
    await downloadPointTemplateXlsx(props.source.protocol)
  } catch (caught) {
    toast.error(describeError(caught))
  } finally {
    downloadingXlsx.value = false
  }
}

/** 下载当前协议的 CSV 导入模板。 */
function downloadCsvTemplate(): void {
  downloadCsv(templateCsv(props.source.protocol), '点位导入模板')
}

/** 导出当前数据源已有点位为 Excel 文件。 */
async function exportExistingXlsx(): Promise<void> {
  if (exportingExisting.value || existingList.value.length === 0) return
  exportingExisting.value = true
  try {
    await downloadPointsExportXlsx(
      existingList.value,
      props.source.protocol,
      props.source.protocol,
    )
    toast.success(`已导出当前 ${existingList.value.length} 个点位`)
  } catch (caught) {
    toast.error(describeError(caught))
  } finally {
    exportingExisting.value = false
  }
}

/** 导出预检异常行 CSV 文件。 */
function handleExportErrors(): void {
  downloadCsv(errorRowsToCsv(errorRows.value), '点位导入异常行')
}

/** 分批提交通过预检的点位导入数据。 */
async function submit(): Promise<void> {
  const items = submittable.value
  if (
    busy.value ||
    isScanning.value ||
    isReading.value ||
    scanError.value ||
    isBlocked.value ||
    items.length === 0
  )
    return
  busy.value = true
  progress.value = { done: 0, total: items.length }
  try {
    outcome.value = await importCsvPoints(
      props.source.id,
      items,
      (next) => (progress.value = next),
      isSkippingExisting.value,
    )
    if (outcome.value.created > 0 || outcome.value.updated > 0) emit('imported')
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <DtModal
    :model-value="modelValue"
    title="批量导入点位"
    :description="`协议：${protocolLabel(source.protocol)} · 支持 Excel（.xlsx）与 CSV 点位表批量新增或按编码增量更新`"
    width="64rem"
    :dirty="isDirty"
    :close-on-backdrop="!busy"
    @update:model-value="handleModalUpdate"
  >
    <div class="flex flex-col gap-3">
      <div
        class="flex flex-col gap-1.5 rounded-md border border-border-subtle bg-surface-sunken/40 px-3 py-2.5"
      >
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex flex-wrap items-center gap-2">
            <DtTag intent="primary" size="sm">第 1 步</DtTag>
            <span class="text-sm font-medium text-text-primary">
              下载协议导入模板
            </span>
            <DtTag size="sm">{{ protocolLabel(source.protocol) }}</DtTag>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <DtButton
              variant="outline"
              size="sm"
              intent="primary"
              icon="download"
              :loading="downloadingXlsx"
              :disabled="busy"
              @click="downloadExcelTemplate"
            >
              下载 Excel 模板 (.xlsx)
            </DtButton>
            <DtButton
              variant="outline"
              size="sm"
              intent="neutral"
              icon="download"
              :disabled="busy"
              @click="downloadCsvTemplate"
            >
              下载 CSV 模板 (.csv)
            </DtButton>
            <DtButton
              v-if="existingCount > 0"
              variant="ghost"
              size="sm"
              intent="neutral"
              icon="table"
              :loading="exportingExisting"
              :disabled="busy || isScanning"
              @click="exportExistingXlsx"
            >
              导出当前 {{ existingCount }} 个点位 (.xlsx)
            </DtButton>
          </div>
        </div>
        <p class="m-0 text-xs text-text-secondary">
          推荐下载 Excel
          模板（含字段下拉校验、协议寻址示例与「填写说明」工作表）；也可直接导出当前点位表批量修改后再上传。
          {{
            REQUIRED_LABELS
          }}为必填项，新增点位还需填写名称和寻址串；已存在相同编码时默认仅更新非空字段（0
          和「否」均为有效值）。
        </p>
      </div>

      <div
        class="flex flex-col gap-1.5 rounded-md border border-dashed px-3 py-2.5 transition-colors"
        :class="
          isDragging
            ? 'border-accent-primary bg-accent-primary/10'
            : 'border-border-default bg-surface-sunken/20'
        "
        @dragover.prevent="isDragging = true"
        @dragleave.prevent="onDragLeave"
        @drop.prevent="onDrop"
      >
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex flex-wrap items-center gap-2">
            <DtTag intent="primary" size="sm">第 2 步</DtTag>
            <span class="text-sm font-medium text-text-primary">
              上传点位表文件
            </span>
            <span class="text-xs text-text-secondary">
              拖拽 .xlsx / .csv 文件至此，或点击右侧按钮选择（单次最多 5,000
              行）
            </span>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <DtFilePicker
              :accept="FILE_ACCEPT"
              label="选择 Excel / CSV 文件"
              size="sm"
              :disabled="busy || isReading"
              @select="onSelect"
            />
            <DtButton
              v-if="fileName && !busy"
              variant="ghost"
              size="sm"
              intent="neutral"
              @click="handleClearFile"
            >
              清空文件
            </DtButton>
          </div>
        </div>

        <div
          v-if="fileName || isReading"
          class="flex flex-wrap items-center gap-2 text-xs text-text-secondary"
        >
          <DtIcon name="paperclip" :size="14" class="shrink-0" />
          <DtTag v-if="fileName" mono size="sm">{{ fileName }}</DtTag>
          <span v-if="isReading" role="status">正在解析工作簿，请稍候…</span>
          <span v-else-if="isScanning" role="status">
            正在扫描当前数据源已有编码…
          </span>
        </div>
      </div>

      <DtNotice
        v-if="scanError"
        role="alert"
        intent="warning"
        icon="alert-triangle"
      >
        已有点位加载失败（{{
          scanError
        }}），暂无法完成导入预检，请重新打开弹窗重试。
      </DtNotice>

      <DtNotice
        v-if="parsed?.fatal"
        role="alert"
        intent="danger"
        icon="alert-circle"
      >
        {{ parsed.fatal }}
      </DtNotice>

      <template v-if="parsed && !parsed.fatal">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex flex-wrap items-center gap-2 text-sm">
            <DtTag intent="success">{{ goodCount }} 行通过字段校验</DtTag>
            <DtTag v-if="errorRows.length > 0" intent="danger">
              {{ errorRows.length }} 行未通过字段校验
            </DtTag>
            <DtTag v-if="conflicting.length > 0" intent="warning">
              已有点位编码 {{ conflicting.length }} 个
            </DtTag>
            <DtTag v-if="duplicated.length > 0" intent="danger">
              文件内重复编码 {{ duplicated.length }} 个
            </DtTag>
          </div>

          <DtSwitch
            v-if="conflicting.length > 0"
            v-model="isSkippingExisting"
            label="跳过已有点位编码"
            :disabled="busy"
          />
        </div>

        <DtNotice
          v-if="isBlocked"
          role="alert"
          intent="danger"
          icon="alert-triangle"
        >
          文件中包含重复的点位编码（{{ duplicated.slice(0, 5).join('、')
          }}{{
            duplicated.length > 5 ? ' 等' : ''
          }}）。同一数据源内的点位编码必须唯一，请修正重复编码后重新导入。
        </DtNotice>

        <DtNotice
          v-if="conflicting.length > 0 && !isSkippingExisting"
          intent="warning"
          icon="alert-triangle"
        >
          将按编码更新 {{ conflicting.length }} 个已有点位，空白字段保留原值。
          点位编码、历史记录和已有绑定保持不变。
        </DtNotice>

        <ImportPreviewSection
          :rows="previewRows"
          :error-rows="errorRows"
          :create-count="createCount"
          :update-count="updateCount"
          :skip-count="skipCount"
          :disabled="busy"
          @export-errors="handleExportErrors"
        />
      </template>

      <template v-if="busy || outcome">
        <DtProgress :value="percent" show-label />
        <p class="m-0 text-xs text-text-secondary" role="status">
          已提交 {{ progress.done }} / {{ progress.total }} 条
        </p>
      </template>

      <template v-if="outcome">
        <DtNotice
          :intent="outcome.failures.length > 0 ? 'warning' : 'success'"
          icon="check"
        >
          已新增 {{ outcome.created }} 个点位，更新
          {{ outcome.updated }} 个，未改动 {{ outcome.unchanged }} 个。
          <template v-if="outcome.unverified > 0">
            其中 {{ outcome.unverified }} 条寻址串未能完成现场验证，原因可能是
            采集会话未建立或验证超时。配置仍会下发，请在采集运行后核对实际读数。
          </template>
        </DtNotice>
        <DtNotice
          v-for="failure in outcome.failures"
          :key="failure.batch"
          role="alert"
          intent="danger"
          icon="alert-circle"
        >
          第 {{ failure.batch }} 批（{{ failure.codes.slice(0, 3).join('、')
          }}{{ failure.codes.length > 3 ? ' 等' : '' }}）未保存：{{
            failure.message
          }}
        </DtNotice>
      </template>
    </div>

    <template #footer>
      <span
        v-if="submittable.length > 0 && !outcome && !isBlocked"
        class="mr-auto text-xs text-text-secondary"
      >
        本次提交：新增 {{ createCount }} 个 · 更新 {{ updateCount }} 个
        <template v-if="skipCount > 0"> · 跳过 {{ skipCount }} 个</template>
      </span>
      <DtButton
        variant="ghost"
        :disabled="busy"
        @click="handleModalUpdate(false)"
      >
        {{ outcome ? '关闭' : '取消' }}
      </DtButton>
      <DtButton
        :disabled="
          isBlocked ||
          isScanning ||
          isReading ||
          !!scanError ||
          submittable.length === 0
        "
        :loading="busy"
        @click="submit"
      >
        导入 {{ submittable.length }} 个点位{{
          batchCount > 1 ? `（分 ${batchCount} 批）` : ''
        }}
      </DtButton>
    </template>
  </DtModal>
</template>
