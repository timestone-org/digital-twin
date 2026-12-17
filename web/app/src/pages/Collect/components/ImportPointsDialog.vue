<script setup lang="ts">
/**
 * @fileoverview 从 CSV 批量导入点位：下模板 → 选文件 → 预检 → 逐批提交。
 *
 * 预检的三类问题分开讲（见 `useCsvPreflight`）；这里只管把它们摆出来。
 *
 * ⚠ 提交按批走，且失败按批列出来：后端一批 200 条且整批原子，前面几批已经
 * 进库了——只说「失败」会让用户以为一条都没进，然后重导一次撞一堆 409。
 */
import { computed, ref, watch } from 'vue'
import type { CollectSource, DtTableColumn } from '@dt/contracts'
import { COLLECT_POINT_BATCH_MAX } from '@dt/contracts'
import {
  DtButton,
  DtCard,
  DtFilePicker,
  DtModal,
  DtNotice,
  DtProgress,
  DtSwitch,
  DtTable,
  DtTag,
  DtIconButton,
} from '@dt/ui'

import { downloadCsv } from '@/utils/downloadJson'
import { CSV_COLUMNS, templateCsv } from '../scripts/pointCsv'
import { importCsvPoints, type CsvImportOutcome } from '../scripts/pointImport'
import { useCsvPreflight } from '../scripts/useCsvPreflight'

const props = defineProps<{
  modelValue: boolean
  source: Pick<CollectSource, 'id' | 'protocol'>
}>()
const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  imported: []
}>()

const ERROR_COLUMNS: readonly DtTableColumn[] = [
  { key: 'line', label: '行', width: '5rem' },
  { key: 'error', label: '问题' },
]

const REQUIRED_LABELS = CSV_COLUMNS.filter((column) => column.required)
  .map((column) => column.label)
  .join('、')

const {
  fileName,
  parsed,
  scanError,
  isSkippingExisting,
  isScanning,
  goodCount,
  errorRows,
  duplicated,
  conflicting,
  submittable,
  isBlocked,
  reset,
  take,
  cancel,
} = useCsvPreflight(() => props.source.protocol)

const busy = ref(false)
const progress = ref({ done: 0, total: 0 })
const outcome = ref<CsvImportOutcome | null>(null)
const isDirty = computed(() => fileName.value !== '' && outcome.value === null)

// ⚠ 逐项监听避免单 getter 返回新数组：数据源 10 秒轮询换引用时会误重置已选文件
watch([() => props.modelValue, () => props.source.id], ([open]) => {
  if (!open) {
    cancel()
    return
  }
  outcome.value = null
  progress.value = { done: 0, total: 0 }
  void reset(props.source.id)
})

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

async function onSelect(files: File[]): Promise<void> {
  const file = files[0]
  if (file === undefined) return
  outcome.value = null
  await take(file)
}

function downloadTemplate(): void {
  downloadCsv(templateCsv(props.source.protocol), '点位导入模板')
}

async function submit(): Promise<void> {
  const items = submittable.value
  if (
    busy.value ||
    isScanning.value ||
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
    width="46rem"
    :dirty="isDirty"
    :close-on-backdrop="!busy"
    @update:model-value="handleModalUpdate"
  >
    <div class="flex flex-col gap-3">
      <div class="flex flex-wrap items-center gap-2">
        <DtIconButton
          variant="outline"
          size="sm"
          intent="neutral"
          icon="download"
          label="下载导入模板"
          @click="downloadTemplate"
        />
        <DtFilePicker
          accept=".csv,text/csv"
          label="选择 CSV 文件"
          size="sm"
          :disabled="busy"
          @select="onSelect"
        />
        <DtTag v-if="fileName" mono size="sm">{{ fileName }}</DtTag>
      </div>

      <p class="m-0 text-xs text-text-secondary">
        导入模板使用带 BOM 的 UTF-8 编码。使用 Excel 编辑后，请保存为 CSV 格式。
        {{ REQUIRED_LABELS }}为必填项。新增点位还需填写名称和寻址串。
        同一数据源中已存在相同编码时，仅更新已填写的字段。留空时保留原值，0
        和「否」均为有效值。
      </p>

      <DtNotice v-if="scanError" intent="warning" icon="alert-triangle">
        已有点位加载失败（{{
          scanError
        }}），暂无法完成导入预检，请重新打开弹窗重试。
      </DtNotice>

      <DtNotice v-if="parsed?.fatal" intent="danger" icon="alert-circle">
        {{ parsed.fatal }}
      </DtNotice>

      <template v-if="parsed && !parsed.fatal">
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

        <DtNotice v-if="isBlocked" intent="danger" icon="alert-triangle">
          文件中包含重复的点位编码（{{ duplicated.slice(0, 5).join('、')
          }}{{
            duplicated.length > 5 ? ' 等' : ''
          }}）。同一数据源内的点位编码必须唯一，请修正重复编码后重新导入。
        </DtNotice>

        <DtSwitch
          v-if="conflicting.length > 0"
          v-model="isSkippingExisting"
          label="跳过已有点位编码"
          :disabled="busy"
        />
        <DtNotice
          v-if="conflicting.length > 0 && !isSkippingExisting"
          intent="warning"
          icon="alert-triangle"
        >
          将按编码更新 {{ conflicting.length }} 个已有点位，空白字段保留原值。
          点位编码、历史记录和已有绑定保持不变。
        </DtNotice>

        <DtCard
          v-if="errorRows.length > 0"
          padding="none"
          class="overflow-hidden"
        >
          <div class="max-h-48 overflow-auto">
            <DtTable
              :columns="ERROR_COLUMNS"
              :rows="errorRows"
              fixed-layout
              caption="未通过字段校验的行"
            >
              <template #cell-line="{ row }">第 {{ row.line }} 行</template>
              <template #cell-error="{ row }">{{ row.error }}</template>
            </DtTable>
          </div>
        </DtCard>
      </template>

      <template v-if="busy || outcome">
        <DtProgress :value="percent" show-label />
        <p class="m-0 text-xs text-text-secondary">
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
      <DtButton
        variant="ghost"
        :disabled="busy"
        @click="handleModalUpdate(false)"
      >
        {{ outcome ? '关闭' : '取消' }}
      </DtButton>
      <DtButton
        :disabled="
          isBlocked || isScanning || !!scanError || submittable.length === 0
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
