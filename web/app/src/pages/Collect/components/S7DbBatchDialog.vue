<script setup lang="ts">
/**
 * @fileoverview 西门子 S7 DB 块批量建点弹窗：支持粘贴 TIA Portal DB 源码/变量表
 * 自动推算偏移量，或按起始字节与步长快速生成连续偏移点位阵列。
 */
import { computed, onUnmounted, ref, watch } from 'vue'
import { COLLECT_MIN_INTERVAL_MS, type DtTableColumn } from '@dt/contracts'
import {
  DtButton,
  DtCard,
  DtCheckbox,
  DtEmpty,
  DtField,
  DtInput,
  DtModal,
  DtNotice,
  DtNumberInput,
  DtSelect,
  DtSwitch,
  DtTable,
  DtTag,
  DtTextarea,
  useToast,
} from '@dt/ui'

import { useFormDirty } from '@/composables/useFormDirty'
import { codeProblems, toPointItems } from '../scripts/importDrafts'
import { loadRomanize } from '../scripts/romanize'
import {
  S7_AREA_OPTIONS,
  S7_AREAS,
  S7_VALUE_KIND_OPTIONS,
  S7_VALUE_KINDS,
  type S7Area,
  type S7ValueKind,
} from '../scripts/s7Address'
import {
  generateS7BatchDrafts,
  parseS7DbSource,
  type S7BatchDraft,
} from '../scripts/s7DbParser'
import { useHttpPointImport } from '../scripts/useHttpPointImport'

const props = defineProps<{ modelValue: boolean; sourceId: string }>()
const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  imported: []
}>()

const SAMPLE_SCL = `DATA_BLOCK "DB_Line1"
STRUCT
  OvenTemp : Real; // 炉膛温度
  OutletPressure : Real; // 出口压力
  MotorRpm : Int; // 电机转速
  ProducedCount : UInt; // 累计产量
  IsRunning : Bool; // 产线运行标志
  HasAlarm : Bool; // 故障告警位
  BatchNo : String[20]; // 当前批次号
END_STRUCT;
END_DATA_BLOCK`

const COLUMNS: readonly DtTableColumn[] = [
  { key: 'select', label: '', width: '2.75rem' },
  { key: 'address', label: '规范寻址串', width: '11rem' },
  { key: 'classic', label: '对照记法', width: '8.5rem' },
  { key: 'name', label: '名称', width: '11rem' },
  { key: 'code', label: '点位编码', width: '11rem' },
  { key: 'type', label: '类型', width: '5rem' },
]

const mode = ref<'source' | 'series'>('source')
const dbNumber = ref<number | undefined>(10)
const sourceText = ref('')

const seriesArea = ref<S7Area>('db')
const seriesStartByte = ref<number | undefined>(0)
const seriesKind = ref<S7ValueKind>('float32')
const seriesStrLength = ref<number | undefined>(20)
const seriesStepBytes = ref<number | undefined>(4)
const seriesCount = ref<number | undefined>(8)
const seriesCodePrefix = ref('temp')
const seriesNamePrefix = ref('温区')

const rows = ref<S7BatchDraft[]>([])
const selected = ref(new Set<string>())
const parseError = ref<string | null>(null)
const skippedLines = ref(0)

const archiveEnabled = ref(true)
const samplingIntervalMs = ref<number | undefined>(1000)
const deadband = ref<number | undefined>(0)
const retentionDays = ref<number | undefined>(0)

const state = useHttpPointImport(() => props.sourceId)
const toast = useToast()

const { isDirty } = useFormDirty(
  [
    mode,
    dbNumber,
    sourceText,
    seriesArea,
    seriesStartByte,
    seriesKind,
    seriesCount,
    seriesCodePrefix,
    seriesNamePrefix,
    rows,
    selected,
    archiveEnabled,
    samplingIntervalMs,
    deadband,
    retentionDays,
  ],
  () => props.modelValue,
)

const hasRows = computed(() => rows.value.length > 0)
const chosen = computed(() =>
  rows.value.filter((row) => selected.value.has(row.id)),
)
const problems = computed(() =>
  codeProblems(chosen.value, state.existing.value),
)
const isBusy = computed(
  () => state.isScanning.value || state.isSubmitting.value,
)
const canSubmit = computed(
  () =>
    !isBusy.value &&
    state.error.value === null &&
    state.outcome.value === null &&
    chosen.value.length > 0 &&
    problems.value.size === 0 &&
    (samplingIntervalMs.value ?? 0) >= COLLECT_MIN_INTERVAL_MS,
)
const outcomeMessage = computed(() => {
  const result = state.outcome.value
  if (result === null) return ''
  return `已创建 ${result.created} 个西门子 S7 点位。`
})

watch(
  () => [props.modelValue, props.sourceId] as const,
  ([open]) => {
    if (!open) {
      state.cancel()
      return
    }
    mode.value = 'source'
    dbNumber.value = 10
    sourceText.value = ''
    rows.value = []
    selected.value = new Set()
    parseError.value = null
    skippedLines.value = 0
    archiveEnabled.value = true
    samplingIntervalMs.value = 1000
    deadband.value = 0
    retentionDays.value = 0
    void state.reset()
  },
  { immediate: true },
)
onUnmounted(state.cancel)

const seriesAreaValue = computed<string>({
  get: () => seriesArea.value,
  set: (value) => {
    seriesArea.value = S7_AREAS.find((one) => one === value) ?? 'db'
  },
})

const seriesKindValue = computed<string>({
  get: () => seriesKind.value,
  set: (value) => {
    const next = S7_VALUE_KINDS.find((one) => one === value) ?? 'float32'
    seriesKind.value = next
    const defaultSteps: Record<S7ValueKind, number> = {
      bool: 1,
      int8: 1,
      uint8: 1,
      int16: 2,
      uint16: 2,
      int32: 4,
      uint32: 4,
      float32: 4,
      float64: 8,
      time: 4,
      string: (seriesStrLength.value ?? 20) + 2,
      char: seriesStrLength.value ?? 20,
    }
    seriesStepBytes.value = defaultSteps[next]
  },
})

function fillSample(): void {
  sourceText.value = SAMPLE_SCL
}

async function parseSource(): Promise<void> {
  const result = parseS7DbSource(
    Math.round(dbNumber.value ?? 10),
    sourceText.value,
    await loadRomanize(),
  )
  rows.value = result.rows
  selected.value = new Set(result.rows.map((row) => row.id))
  parseError.value = result.error
  skippedLines.value = result.skippedLines
  state.outcome.value = null
}

function generateSeries(): void {
  const result = generateS7BatchDrafts({
    area: seriesArea.value,
    dbNumber: Math.round(dbNumber.value ?? 10),
    startByte: Math.round(seriesStartByte.value ?? 0),
    stepBytes: Math.round(seriesStepBytes.value ?? 4),
    count: Math.round(seriesCount.value ?? 8),
    kind: seriesKind.value,
    strLength: Math.round(seriesStrLength.value ?? 20),
    codePrefix: seriesCodePrefix.value,
    namePrefix: seriesNamePrefix.value,
  })
  rows.value = result.rows
  selected.value = new Set(result.rows.map((row) => row.id))
  parseError.value = result.error
  skippedLines.value = 0
  state.outcome.value = null
}

function toggleRow(id: string, enabled: boolean): void {
  const next = new Set(selected.value)
  if (enabled) next.add(id)
  else next.delete(id)
  selected.value = next
}

function updateRow(id: string, key: 'name' | 'code', value: string): void {
  rows.value = rows.value.map((row) =>
    row.id === id ? { ...row, [key]: value } : row,
  )
}

async function submit(): Promise<void> {
  if (!canSubmit.value) return
  if (chosen.value.some((row) => row.name.trim() === '')) {
    parseError.value = '点位名称不能为空'
    return
  }
  const items = toPointItems(chosen.value, {
    fallbackType: 'float',
    samplingIntervalMs: samplingIntervalMs.value ?? 1000,
    archiveEnabled: archiveEnabled.value,
    deadband: deadband.value ?? 0,
    retentionDays: retentionDays.value ?? 0,
  }).map((item, index) => ({
    ...item,
    description: chosen.value[index]?.description || null,
  }))
  await state.submit(items, () => emit('imported'))
  const outcome = state.outcome.value
  if (
    outcome !== null &&
    outcome.created > 0 &&
    outcome.failures.length === 0
  ) {
    toast.success(outcomeMessage.value)
    emit('update:modelValue', false)
  }
}
</script>

<template>
  <DtModal
    :model-value="modelValue"
    :dirty="isDirty"
    title="从 DB 块批量生成点位"
    width="68rem"
    :close-on-backdrop="!isBusy"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <div class="flex flex-col gap-3">
      <DtNotice
        v-if="state.outcome.value"
        :intent="state.outcome.value.failures.length ? 'danger' : 'success'"
        icon="check"
      >
        {{ outcomeMessage }}
      </DtNotice>
      <DtNotice
        v-for="failure in state.outcome.value?.failures ?? []"
        :key="failure.batch"
        intent="danger"
        icon="alert-circle"
      >
        第 {{ failure.batch }} 批创建失败：{{ failure.message }}
      </DtNotice>

      <div class="flex flex-wrap items-center gap-2">
        <DtButton
          size="sm"
          :variant="mode === 'source' ? 'solid' : 'outline'"
          :intent="mode === 'source' ? 'primary' : 'neutral'"
          :disabled="isBusy"
          @click="mode = 'source'"
        >
          粘贴 TIA DB 源码 / 变量表
        </DtButton>
        <DtButton
          size="sm"
          :variant="mode === 'series' ? 'solid' : 'outline'"
          :intent="mode === 'series' ? 'primary' : 'neutral'"
          :disabled="isBusy"
          @click="mode = 'series'"
        >
          连续偏移阵列生成
        </DtButton>
      </div>

      <template v-if="mode === 'source'">
        <div class="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <DtField label="目标 DB 块编号" required>
            <DtNumberInput
              v-model="dbNumber"
              :range="{ min: 1, max: 65535, step: 1 }"
              :disabled="isBusy"
              aria-label="目标 DB 块编号"
            />
          </DtField>
          <div class="flex items-end gap-2 sm:col-span-2">
            <DtButton
              variant="outline"
              size="sm"
              :disabled="isBusy"
              @click="fillSample"
            >
              填入 DB 源码示例
            </DtButton>
            <DtButton
              variant="outline"
              size="sm"
              :disabled="isBusy || sourceText.trim() === ''"
              @click="void parseSource()"
            >
              解析并预览
            </DtButton>
          </div>
        </div>
        <DtTextarea
          v-model="sourceText"
          label="DB 源码（SCL/STL）或从 Excel 复制的制表符变量表"
          hint="支持 TIA Portal 右键「从块生成源」文本，按非优化 DB 对齐规则自动推算偏移；若含偏移列则优先采用显式偏移。"
          :placeholder="SAMPLE_SCL"
          :rows="5"
          :disabled="isBusy"
          mono
        />
      </template>

      <template v-else>
        <div class="grid grid-cols-1 gap-3 sm:grid-cols-4">
          <DtSelect
            v-model="seriesAreaValue"
            label="存储区"
            :options="S7_AREA_OPTIONS"
            :disabled="isBusy"
          />
          <DtField v-if="seriesArea === 'db'" label="DB 块编号" required>
            <DtNumberInput
              v-model="dbNumber"
              :range="{ min: 1, max: 65535, step: 1 }"
              :disabled="isBusy"
            />
          </DtField>
          <DtField label="起始字节偏移" required>
            <DtNumberInput
              v-model="seriesStartByte"
              :range="{ min: 0, max: 65535, step: 1 }"
              :disabled="isBusy"
            />
          </DtField>
          <DtSelect
            v-model="seriesKindValue"
            label="数据类型"
            :options="S7_VALUE_KIND_OPTIONS"
            :disabled="isBusy"
          />
        </div>
        <div class="grid grid-cols-1 gap-3 sm:grid-cols-4">
          <DtField label="生成数量（1–200）" required>
            <DtNumberInput
              v-model="seriesCount"
              :range="{ min: 1, max: 200, step: 1 }"
              :disabled="isBusy"
            />
          </DtField>
          <DtField
            v-if="seriesKind !== 'bool'"
            label="字节步长"
            hint="连续排列默认等于类型字节数，结构体可调大步长。"
          >
            <DtNumberInput
              v-model="seriesStepBytes"
              :range="{ min: 1, max: 1024, step: 1 }"
              :disabled="isBusy"
            />
          </DtField>
          <DtField label="编码前缀">
            <DtInput
              v-model="seriesCodePrefix"
              class="font-mono"
              placeholder="temp"
              :disabled="isBusy"
            />
          </DtField>
          <DtField label="名称前缀">
            <DtInput
              v-model="seriesNamePrefix"
              placeholder="温区"
              :disabled="isBusy"
            />
          </DtField>
        </div>
        <div>
          <DtButton
            variant="outline"
            size="sm"
            :disabled="isBusy"
            @click="generateSeries"
          >
            生成点位预览
          </DtButton>
        </div>
      </template>

      <DtNotice v-if="parseError" intent="danger" icon="alert-circle">
        {{ parseError }}
      </DtNotice>
      <DtNotice v-if="state.error.value" intent="danger" icon="alert-circle">
        {{ state.error.value }}
      </DtNotice>
      <DtNotice v-if="skippedLines > 0" intent="info" icon="alert-circle">
        已忽略 {{ skippedLines }} 行不支持的复合结构或空行（如嵌套
        Struct/Array），其余基础字段已展开。
      </DtNotice>
      <DtNotice v-if="problems.size > 0" intent="warning" icon="alert-triangle">
        有
        {{ problems.size }}
        个已选点位的编码无效、重复或与当前数据源冲突，请修改后提交。
      </DtNotice>

      <DtEmpty
        v-if="!hasRows && !parseError"
        size="inline"
        title="点击解析或生成后，在此核对偏移、名称与编码再批量入库。"
      />

      <DtCard v-if="hasRows" padding="none" class="overflow-hidden">
        <div class="max-h-64 overflow-auto">
          <DtTable
            :columns="COLUMNS"
            :rows="rows"
            fixed-layout
            caption="待创建 S7 点位预览"
          >
            <template #cell-select="{ row }">
              <DtCheckbox
                :model-value="selected.has(row.id)"
                :aria-label="`选择 ${row.name}`"
                :disabled="isBusy"
                @update:model-value="toggleRow(row.id, $event)"
              />
            </template>
            <template #cell-address="{ row }">
              <DtTag mono size="sm">{{ row.address }}</DtTag>
            </template>
            <template #cell-classic="{ row }">
              <span class="font-mono text-xs text-text-secondary">{{
                row.classic
              }}</span>
            </template>
            <template #cell-name="{ row }">
              <DtInput
                :model-value="row.name"
                size="sm"
                :disabled="isBusy"
                @update:model-value="updateRow(row.id, 'name', $event)"
              />
            </template>
            <template #cell-code="{ row }">
              <DtInput
                :model-value="row.code"
                size="sm"
                class="font-mono"
                :disabled="isBusy"
                @update:model-value="updateRow(row.id, 'code', $event)"
              />
              <span
                v-if="problems.has(row.address)"
                class="block text-xs text-state-danger"
              >
                {{ problems.get(row.address) }}
              </span>
            </template>
            <template #cell-type="{ row }">
              <span class="text-xs text-text-secondary">{{
                row.fieldType
              }}</span>
            </template>
          </DtTable>
        </div>
      </DtCard>

      <template v-if="hasRows">
        <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <DtField
            label="采样周期（毫秒）"
            hint="实际采样周期取点位配置与数据源轮询周期较大值。"
          >
            <DtNumberInput
              v-model="samplingIntervalMs"
              :range="{ min: COLLECT_MIN_INTERVAL_MS, step: 100 }"
              :disabled="isBusy"
            />
          </DtField>
          <DtSwitch
            v-model="archiveEnabled"
            class="sm:self-center"
            label="导入时启用历史归档"
            :disabled="isBusy"
          />
        </div>
        <div
          v-if="archiveEnabled"
          class="grid grid-cols-1 gap-3 sm:grid-cols-2"
        >
          <DtField label="归档死区" hint="设为 0 时，数值变化即归档。">
            <DtNumberInput
              v-model="deadband"
              :range="{ min: 0, step: 0.1 }"
              :disabled="isBusy"
            />
          </DtField>
          <DtField label="保留期（天）" hint="设为 0 时使用全局保留策略。">
            <DtNumberInput
              v-model="retentionDays"
              :range="{ min: 0, step: 1 }"
              :disabled="isBusy"
            />
          </DtField>
        </div>
      </template>
    </div>

    <template #footer>
      <DtButton
        variant="ghost"
        intent="neutral"
        :disabled="isBusy"
        @click="emit('update:modelValue', false)"
      >
        {{ state.outcome.value ? '关闭' : '取消' }}
      </DtButton>
      <DtButton
        :disabled="!canSubmit"
        :loading="state.isSubmitting.value"
        @click="submit"
      >
        创建 {{ chosen.length }} 个点位
      </DtButton>
    </template>
  </DtModal>
</template>
