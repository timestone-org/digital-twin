<script setup lang="ts">
/** @fileoverview 知识库原件的工作簿预览组件，支持多工作表切换并按行上限展示表格内容。 */
import { computed, onUnmounted, ref, watch } from 'vue'
import readXlsxFile from 'read-excel-file/browser'
import type { Row, Sheet } from 'read-excel-file/browser'
import type { DtTableColumn } from '@dt/contracts'
import { DtCard, DtSegmented, DtSpinner, DtTable } from '@dt/ui'

const props = defineProps<{ blob: Blob }>()

const MAX_ROWS = 400 // 单张工作表最多展示的行数（含表头）

/** 表格预览组件使用的单行数据记录。 */
interface SheetRow {
  id: string
  [column: string]: string
}

const sheets = ref<readonly Sheet[]>([])
const picked = ref('')
const isLoading = ref(true)
const failure = ref('')
let isAlive = true

const tabs = computed(() =>
  sheets.value.map((one) => ({ value: one.sheet, label: one.sheet })),
)

const current = computed(
  () => sheets.value.find((one) => one.sheet === picked.value) ?? null,
)

/** 表头单元格集合，空表时为空数组。 */
const head = computed<Row>(() => current.value?.data[0] ?? [])

const columns = computed<readonly DtTableColumn[]>(() =>
  head.value.map((cell, at) => ({ key: `c${at}`, label: cellText(cell) })),
)

const rows = computed<readonly SheetRow[]>(() =>
  (current.value?.data.slice(1, MAX_ROWS) ?? []).map(toRow),
)

/**
 * 将一行单元格转换为表格行记录。
 * @param cells 当前行单元格集合
 * @param at 行序号
 */
function toRow(cells: Row, at: number): SheetRow {
  const made: SheetRow = { id: String(at) }
  cells.forEach((cell, column) => {
    made[`c${column}`] = cellText(cell)
  })
  return made
}

const hidden = computed(() =>
  Math.max((current.value?.data.length ?? 0) - MAX_ROWS, 0),
)

/**
 * 解析并加载工作簿内容，更新工作表列表与提示状态。
 * @param blob 工作簿文件内容
 */
async function load(blob: Blob): Promise<void> {
  isLoading.value = true
  failure.value = ''
  try {
    const made = await readXlsxFile(blob)
    if (!isAlive) return
    sheets.value = made
    picked.value = made[0]?.sheet ?? ''
    if (made.length === 0) {
      failure.value = '工作簿中未找到工作表。请下载原件后使用 Excel 查看。'
    }
  } catch {
    failure.value = '工作簿预览失败，请下载原件后使用 Excel 查看。'
  } finally {
    if (isAlive) isLoading.value = false
  }
}

/**
 * 将单元格原始值格式化为用于展示的文本。
 * @param value 单元格原始值
 */
function cellText(value: unknown): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10)
  if (typeof value === 'string') return value
  if (typeof value === 'number') return String(value)
  if (typeof value === 'boolean') return value ? '是' : '否'
  return ''
}

watch(() => props.blob, load, { immediate: true })

onUnmounted(() => {
  isAlive = false
})
</script>

<template>
  <div class="doc-sheet">
    <DtSpinner v-if="isLoading" />
    <p v-else-if="failure !== ''" class="doc-sheet__note">{{ failure }}</p>
    <DtSegmented
      v-else-if="tabs.length > 1"
      v-model="picked"
      class="doc-sheet__tabs"
      variant="tabs"
      aria-label="工作表"
      :options="tabs"
    />
    <DtCard
      v-if="current !== null && head.length > 0"
      padding="none"
      class="doc-sheet__table"
    >
      <DtTable :columns="columns" :rows="rows" min-width="0">
        <template
          v-for="column in columns"
          #[`cell-${column.key}`]="{ row }"
          :key="column.key"
        >
          {{ row[column.key] ?? '' }}
        </template>
      </DtTable>
    </DtCard>
    <p v-else-if="current !== null && !isLoading" class="doc-sheet__note">
      当前工作表暂无数据。
    </p>
    <p v-if="hidden > 0" class="doc-sheet__note">
      另有 {{ hidden }} 行未显示，请下载原件查看完整内容。
    </p>
  </div>
</template>

<style scoped lang="scss">
.doc-sheet {
  min-height: 0;
  flex: 1;
  padding: 0 0 12px;
  overflow: auto;
  background: var(--surface-panel);

  &__tabs {
    position: sticky;
    top: 0;
    z-index: 1;
    padding: 8px 12px;
    background: var(--surface-panel);
  }

  &__table {
    margin: 0 12px;
    overflow: hidden;
  }

  &__note {
    margin: 12px;
    color: var(--text-secondary);
    font-size: 0.75rem;
  }
}
</style>
