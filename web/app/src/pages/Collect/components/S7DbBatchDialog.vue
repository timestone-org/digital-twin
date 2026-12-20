<script setup lang="ts">
/** @fileoverview 西门子 S7 DB 块批量建点弹窗，支持源码解析与连续偏移阵列生成。 */
import { computed, onUnmounted, ref, shallowRef, watch } from 'vue'
import { COLLECT_MIN_INTERVAL_MS } from '@dt/contracts'
import {
  DtButton,
  DtEmpty,
  DtField,
  DtFilePicker,
  DtInput,
  DtModal,
  DtNotice,
  DtNumberInput,
  DtSelect,
  DtSwitch,
  DtTag,
  DtTextarea,
  useToast,
} from '@dt/ui'

import { useFormDirty } from '@/composables/useFormDirty'
import { codeProblems, toPointItems } from '../scripts/importDrafts'
import { pointCodeProblem } from '../scripts/pointCode'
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
import S7DbPreviewSection from './S7DbPreviewSection.vue'

const props = defineProps<{ modelValue: boolean; sourceId: string }>()
const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  imported: []
}>()

const DB_FILE_ACCEPT = '.db,.scl,.stl,.txt,.tsv,.csv,text/plain' // 允许上传的 DB 源文件类型
const DB_NAME_PATTERN = /(?:^|[^a-z0-9])db(\d{1,5})(?:$|[^0-9])/i // 从文件名提取 DB 编号的匹配规则

// 示例 DB 源码模板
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

const mode = ref<'source' | 'series'>('source')
const dbNumber = ref<number | undefined>(10)
const sourceText = ref('')
const sourceFileName = ref('')

const seriesArea = ref<S7Area>('db')
const seriesStartByte = ref<number | undefined>(0)
const seriesKind = ref<S7ValueKind>('float32')
const seriesStrLength = ref<number | undefined>(20)
const seriesStepBytes = ref<number | undefined>(4)
const seriesCount = ref<number | undefined>(8)
const seriesCodePrefix = ref('temp')
const seriesNamePrefix = ref('温区')

const rows = shallowRef<S7BatchDraft[]>([])
const selected = shallowRef(new Set<string>())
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
    seriesStrLength,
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

const isStringSeries = computed(
  () => seriesKind.value === 'string' || seriesKind.value === 'char',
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
    sourceFileName.value = ''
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

/** 返回数据类型对应的默认字节步长。 @param kind 数据类型 @param strLen 字符串长度 */
function defaultStepFor(kind: S7ValueKind, strLen: number): number {
  const steps: Record<S7ValueKind, number> = {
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
    string: strLen + 2,
    char: strLen,
  }
  return steps[kind]
}

const seriesKindValue = computed<string>({
  get: () => seriesKind.value,
  set: (value) => {
    const next = S7_VALUE_KINDS.find((one) => one === value) ?? 'float32'
    seriesKind.value = next
    seriesStepBytes.value = defaultStepFor(next, seriesStrLength.value ?? 20)
  },
})

watch(seriesStrLength, (next) => {
  if (!isStringSeries.value || next === undefined || next < 1) return
  seriesStepBytes.value = defaultStepFor(seriesKind.value, Math.round(next))
})

/** 填入示例 DB 源码并清空文件名。 */
function fillSample(): void {
  sourceFileName.value = ''
  sourceText.value = SAMPLE_SCL
}

/** 读取并解析上传的 DB 源文件。 @param files 选中的文件列表 */
async function onSourceFile(files: File[]): Promise<void> {
  const file = files[0]
  if (file === undefined) return
  try {
    const raw = await file.text()
    sourceFileName.value = file.name
    sourceText.value = raw.startsWith('\uFEFF') ? raw.slice(1) : raw
    const match = DB_NAME_PATTERN.exec(file.name)
    const inferred = match ? Number(match[1]) : 0
    if (inferred >= 1 && inferred <= 65_535) dbNumber.value = inferred
    await parseSource()
  } catch {
    parseError.value = 'DB 源文件读取失败，请确认文件为 UTF-8 文本格式'
  }
}

/** 解析当前 DB 源码文本并刷新预览列表。 */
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

/** 按阵列参数生成连续点位预览列表。 */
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

/** 切换单条预览点位的选中状态。 @param id 预览行标识 @param enabled 是否选中 */
function toggleRow(id: string, enabled: boolean): void {
  const next = new Set(selected.value)
  if (enabled) next.add(id)
  else next.delete(id)
  selected.value = next
}

/** 全选全部预览点位。 */
function selectAllRows(): void {
  selected.value = new Set(rows.value.map((row) => row.id))
}

/** 清空当前选中的预览点位。 */
function clearSelection(): void {
  selected.value = new Set()
}

/** 更新单条预览点位的名称或编码。 @param id 预览行标识 @param key 修改字段 @param value 新值 */
function updateRow(id: string, key: 'name' | 'code', value: string): void {
  rows.value = rows.value.map((row) =>
    row.id === id ? { ...row, [key]: value } : row,
  )
}

/** 为冲突编码生成可用的唯一点位编码。 @param base 原始编码 @param used 已占用编码集合 */
function nextUniqueCode(base: string, used: Set<string>): string {
  const clean =
    pointCodeProblem(base) === null
      ? base
      : base.replace(/[\s:]+/g, '_').slice(0, 56) || 's7_point'
  if (!used.has(clean) && pointCodeProblem(clean) === null) return clean
  for (let seq = 2; seq < 10_000; seq += 1) {
    const suffix = `_${seq}`
    const candidate = `${clean.slice(0, 64 - suffix.length)}${suffix}`
    if (!used.has(candidate) && pointCodeProblem(candidate) === null)
      return candidate
  }
  return clean
}

/** 对当前选中的冲突编码自动去重。 */
function dedupeConflictingCodes(): void {
  const used = new Set(state.existing.value)
  rows.value = rows.value.map((row) => {
    if (!selected.value.has(row.id)) return row
    const trimmed = row.code.trim()
    const resolved = nextUniqueCode(trimmed || 's7_point', used)
    used.add(resolved)
    return resolved === row.code ? row : { ...row, code: resolved }
  })
}

/** 提交已选点位并处理创建结果反馈。 */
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
    description="支持导入或粘贴 TIA Portal DB 源码自动对齐偏移，或按步长批量生成连续点位阵列"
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
        role="alert"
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
          <div
            class="flex flex-wrap items-center gap-2 self-end pb-0.5 sm:col-span-2"
          >
            <DtFilePicker
              :accept="DB_FILE_ACCEPT"
              label="上传 DB 源文件"
              size="sm"
              :disabled="isBusy"
              @select="onSourceFile"
            />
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
              intent="primary"
              :disabled="isBusy || sourceText.trim() === ''"
              @click="void parseSource()"
            >
              解析并预览
            </DtButton>
            <DtTag v-if="sourceFileName" mono size="sm">
              {{ sourceFileName }}
            </DtTag>
          </div>
        </div>
        <DtTextarea
          v-model="sourceText"
          label="DB 源码（SCL/STL）或从 Excel 复制的制表符变量表"
          hint="支持 TIA Portal 右键「从块生成源」导出的 .db/.scl 文本，按非优化 DB 对齐规则自动推算偏移；若含偏移列则优先采用显式偏移。"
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
            v-if="isStringSeries"
            label="字符长度（1–200）"
            hint="STRING[N] 实际占 N+2 字节，CHAR[N] 占 N 字节。"
            required
          >
            <DtNumberInput
              v-model="seriesStrLength"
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
            intent="primary"
            :disabled="isBusy"
            @click="generateSeries"
          >
            生成点位预览
          </DtButton>
        </div>
      </template>

      <DtNotice
        v-if="parseError"
        role="alert"
        intent="danger"
        icon="alert-circle"
      >
        {{ parseError }}
      </DtNotice>
      <DtNotice
        v-if="state.error.value"
        role="alert"
        intent="danger"
        icon="alert-circle"
      >
        {{ state.error.value }}
      </DtNotice>
      <DtNotice v-if="skippedLines > 0" intent="info" icon="alert-circle">
        已忽略 {{ skippedLines }} 行不支持的复合结构或空行（如嵌套
        Struct/Array），其余基础字段已展开。
      </DtNotice>
      <DtNotice
        v-if="problems.size > 0"
        role="alert"
        intent="warning"
        icon="alert-triangle"
      >
        有
        {{ problems.size }}
        个已选点位的编码无效、重复或与当前数据源冲突，可手动修改或点击「自动去重冲突编码」。
      </DtNotice>

      <DtEmpty
        v-if="!hasRows && !parseError"
        size="inline"
        title="上传/粘贴 DB 源码或设置连续阵列参数后，在此核对偏移、名称与编码再批量入库。"
      />

      <S7DbPreviewSection
        v-if="hasRows"
        :rows="rows"
        :selected="selected"
        :problems="problems"
        :disabled="isBusy"
        @toggle-row="toggleRow"
        @select-all="selectAllRows"
        @clear-selection="clearSelection"
        @update-row="updateRow"
        @dedupe-codes="dedupeConflictingCodes"
      />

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
