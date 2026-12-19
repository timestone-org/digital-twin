<script setup lang="ts">
/**
 * @fileoverview 把浏览树中勾选的节点批量导入为点位；逐行确认点位编码，并统一
 * 设置数据类型兜底、采样间隔与记录历史默认。
 *
 * ⚠ 「归档死区」写的是点位的 `deadband`：归档准入按它判定（变化幅度不超过它
 * 就不落库），单点位可后续在「点位设置」里改。
 * ⚠ 编码由寻址串推、中文名按拼音推、撞名自动挂序号，但推出来的**只是建议**：
 * 有一行不合法就不许提交——后端一批是原子的，一条编码不合规是整批被拒。
 */
import { computed, ref, watch } from 'vue'
import type {
  CollectDataType,
  CollectPointItemInput,
  DtNumberRange,
  DtSelectOption,
} from '@dt/contracts'
import { COLLECT_MIN_INTERVAL_MS } from '@dt/contracts'
import {
  DtButton,
  DtField,
  DtModal,
  DtNotice,
  DtNumberInput,
  DtPagination,
  DtSelect,
  DtSwitch,
} from '@dt/ui'

import { useFormDirty } from '@/composables/useFormDirty'
import type { ImportDraft } from '../scripts/importDrafts'
import { codeProblems, toPointItems } from '../scripts/importDrafts'
import ImportDraftRow from './ImportDraftRow.vue'

const props = withDefaults(
  defineProps<{
    modelValue: boolean
    drafts: readonly ImportDraft[]
    /** 库里已经用掉的编码，用来判重。 */
    takenCodes: ReadonlySet<string>
    loading?: boolean | undefined
  }>(),
  { loading: false },
)

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  confirm: [items: CollectPointItemInput[]]
}>()

const DATA_TYPES: readonly DtSelectOption[] = [
  { value: 'float', label: '浮点数' },
  { value: 'int', label: '整数' },
  { value: 'bool', label: '布尔' },
  { value: 'string', label: '字符串' },
]
const SAMPLING_RANGE: DtNumberRange = {
  min: COLLECT_MIN_INTERVAL_MS,
  step: 100,
}
const DEADBAND_RANGE: DtNumberRange = { min: 0, step: 0.1, precision: 3 }
// 下限是 0 而不是 1：0 是「跟随全局策略」这一档的表达，提交时落成 null
const RETENTION_RANGE: DtNumberRange = { min: 0, step: 1 }

const isBusy = computed(() => props.loading === true)

/** 本地可改的一份；改编码不该回写到浏览树上。 */
const rows = ref<ImportDraft[]>([])
const DRAFT_PAGE_SIZE = 50
const page = ref(1)
const pageOffset = computed(() => (page.value - 1) * DRAFT_PAGE_SIZE)
const visibleRows = computed(() =>
  rows.value.slice(pageOffset.value, pageOffset.value + DRAFT_PAGE_SIZE),
)
const fallbackType = ref<CollectDataType>('float')
const samplingIntervalMs = ref(1000)
const archiveEnabled = ref(true)
const deadband = ref(0)
const retentionDays = ref(0)

// ⚠ 填了一半误点遮罩就全没了；脏着时由 DtModal 拦下误关
const { isDirty } = useFormDirty(
  [samplingIntervalMs, archiveEnabled, deadband, retentionDays, rows],
  () => props.modelValue,
)

watch(
  () => props.modelValue,
  (open) => {
    if (!open) return
    rows.value = props.drafts.map((draft) => ({ ...draft }))
    page.value = 1
    fallbackType.value = 'float'
    samplingIntervalMs.value = 1000
    archiveEnabled.value = true
    deadband.value = 0
    retentionDays.value = 0
  },
  { immediate: true },
)

// 开着时草稿被换掉（部分批次失败后只留没进去的那些）：换行，统一默认照旧
watch(
  () => props.drafts,
  (drafts) => {
    if (!props.modelValue) return
    rows.value = drafts.map((draft) => ({ ...draft }))
    page.value = 1
  },
)

const count = computed(() => rows.value.length)
const problems = computed(() => codeProblems(rows.value, props.takenCodes))
const typeless = computed(
  () => rows.value.filter((row) => row.fieldType === null).length,
)

function setCode(index: number, code: string): void {
  const row = rows.value[pageOffset.value + index]
  if (row !== undefined) row.code = code
}

function showFirstProblem(): void {
  const index = rows.value.findIndex((row) => problems.value.has(row.address))
  if (index >= 0) page.value = Math.floor(index / DRAFT_PAGE_SIZE) + 1
}

/** 提交前再判一次：编码有毛病就不发，后端一批原子，一条不合规是整批被拒。 */
function confirm(): void {
  if (isBusy.value || count.value === 0 || problems.value.size > 0) return
  emit(
    'confirm',
    toPointItems(rows.value, {
      fallbackType: fallbackType.value,
      samplingIntervalMs: samplingIntervalMs.value,
      archiveEnabled: archiveEnabled.value,
      deadband: deadband.value,
      retentionDays: retentionDays.value,
    }),
  )
}
</script>

<template>
  <DtModal
    :model-value="modelValue"
    :dirty="isDirty"
    title="导入选中节点"
    width="48rem"
    :close-on-backdrop="!isBusy"
    @update:model-value="
      ($event || !isBusy) && emit('update:modelValue', $event)
    "
  >
    <div class="flex flex-col gap-3">
      <DtNotice v-if="problems.size > 0" intent="warning" icon="alert-triangle">
        有 {{ problems.size }} 行点位编码需要修正。编码支持 #、=、;
        等英文符号，最多 64
        个字符，不能含空白、控制字符或冒号；中文名称已自动转换为拼音编码，可手动修改。
      </DtNotice>
      <DtButton
        v-if="problems.size > 0"
        variant="ghost"
        @click="showFirstProblem"
      >
        定位首个编码问题
      </DtButton>

      <p class="m-0 text-sm text-text-secondary">
        将导入
        <span class="text-accent-on-surface">{{ count }}</span>
        个节点为采集点位。
      </p>

      <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <DtField label="采样周期（毫秒）" hint="统一应用到所有导入节点。">
          <DtNumberInput v-model="samplingIntervalMs" :range="SAMPLING_RANGE" />
        </DtField>
        <DtField
          label="默认数据类型"
          :hint="`仅适用于未识别数据类型的 ${typeless} 个节点。`"
        >
          <DtSelect v-model="fallbackType" :options="DATA_TYPES" />
        </DtField>
      </div>

      <!-- 记录历史默认（统一应用到本批全部节点；单点位可后续在表格里改） -->
      <label
        class="flex items-center justify-between rounded-md border border-border-subtle bg-surface-sunken/40 px-3 py-2.5"
      >
        <span class="text-sm text-text-secondary">导入时启用历史归档</span>
        <DtSwitch v-model="archiveEnabled" aria-label="导入时启用历史归档" />
      </label>
      <div v-if="archiveEnabled" class="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <DtField
          label="归档死区"
          help="数值与上次归档值的差值绝对值超过死区时，系统记录新值。质量变化或心跳到期也会触发归档。"
          hint="设为 0 时，数值变化即归档。"
        >
          <DtNumberInput v-model="deadband" :range="DEADBAND_RANGE" />
        </DtField>
        <DtField label="保留期（天）" hint="设为 0 时使用全局保留策略。">
          <DtNumberInput v-model="retentionDays" :range="RETENTION_RANGE" />
        </DtField>
      </div>

      <div
        class="max-h-72 overflow-y-auto rounded-md border border-border-subtle"
      >
        <ImportDraftRow
          v-for="(row, index) in visibleRows"
          :key="row.address"
          :draft="row"
          :fallback-type="fallbackType"
          :problem="problems.get(row.address)"
          :disabled="isBusy"
          @update:code="setCode(index, $event)"
        />
      </div>
      <DtPagination
        v-if="count > DRAFT_PAGE_SIZE"
        v-model:page="page"
        :size="DRAFT_PAGE_SIZE"
        :total="count"
        :size-options="[DRAFT_PAGE_SIZE]"
        aria-label="节点草稿分页"
      />
    </div>

    <template #footer>
      <DtButton
        variant="ghost"
        intent="neutral"
        :disabled="isBusy"
        @click="emit('update:modelValue', false)"
      >
        取消
      </DtButton>
      <DtButton
        icon="download"
        :loading="isBusy"
        :disabled="count === 0 || problems.size > 0"
        @click="confirm"
      >
        导入 {{ count }} 个节点
      </DtButton>
    </template>
  </DtModal>
</template>
