<script setup lang="ts">
/** @fileoverview 台账列引用选择器组件，支持选择台账与数据列并生成绑定身份标识。 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type {
  DatasetColumn,
  DatasetTableSummary,
  DtSelectOption,
} from '@dt/contracts'
import { datasetBindingKey, parseDatasetBindingKey } from '@dt/contracts'
import { DtNotice, DtSelect } from '@dt/ui'

import * as dataset from '@/api/dataset'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch } from '@/composables/useRacedFetch'

const TABLE_PAGE_SIZE = 200 // 台账列表单次拉取数量

const props = defineProps<{
  /** 当前已配置的台账列绑定标识。 */
  datasetKey: string
}>()

const emit = defineEmits<{ pick: [key: string] }>()

const parsed = computed(() => parseDatasetBindingKey(props.datasetKey))

const tables = ref<readonly DatasetTableSummary[]>([])
const columns = ref<readonly DatasetColumn[]>([])
const tablesFailure = ref('')
const columnsFailure = ref('')

const columnsFetch = useRacedFetch()

const tableOptions = computed<DtSelectOption[]>(() =>
  tables.value.map((table) => ({
    value: table.code,
    label: `${table.name}（${table.code}）`,
  })),
)

const tableCode = computed(
  () =>
    parsed.value?.code ??
    tables.value.find(
      (table) => datasetBindingKey(table.code, '') === props.datasetKey,
    )?.code ??
    '',
)

const columnOptions = computed<DtSelectOption[]>(() =>
  columns.value.map((column) => ({
    value: column.key,
    label: column.unit ? `${column.name}（${column.unit}）` : column.name,
  })),
)

const tableId = computed(
  () => tables.value.find((item) => item.code === tableCode.value)?.id ?? '',
)

/** 加载可选台账列表。 */
async function loadTables(): Promise<void> {
  try {
    const page = await dataset.listDatasetTables({ size: TABLE_PAGE_SIZE })
    tables.value = page.items
  } catch (caught) {
    tablesFailure.value = describeError(caught)
  }
}

/**
 * 加载指定台账的数据列列表；标识为空时清空列清单。
 * @param id 台账标识
 */
function loadColumns(id: string): void {
  columnsFetch.cancel()
  columns.value = []
  columnsFailure.value = ''
  if (id === '') return
  void columnsFetch.run(() => dataset.listDatasetColumns(id), {
    ok: (list) => {
      columns.value = list
    },
    fail: (caught: unknown) => {
      columnsFailure.value = describeError(caught)
    },
    settled: () => undefined,
  })
}

/**
 * 切换所选台账并清空已选列标识。
 * @param code 目标台账编码
 */
function pickTable(code: string): void {
  emit('pick', datasetBindingKey(code, ''))
}

/**
 * 选中当前台账下的指定数据列。
 * @param key 目标数据列键
 */
function pickColumn(key: string): void {
  const code = tableCode.value
  if (code === '') return
  emit('pick', datasetBindingKey(code, key))
}

watch(tableId, loadColumns, { immediate: true })
onBeforeUnmount(columnsFetch.cancel)
onMounted(() => {
  void loadTables()
})
</script>

<template>
  <div class="dt-config-grid">
    <DtSelect
      label="台账"
      :model-value="tableCode"
      :options="tableOptions"
      size="sm"
      aria-label="台账"
      :display="{ placeholder: '请选择台账' }"
      @update:model-value="pickTable"
    />
    <DtSelect
      label="列"
      :model-value="parsed?.columnKey ?? ''"
      :options="columnOptions"
      size="sm"
      aria-label="列"
      :disabled="tableId === ''"
      :display="{ placeholder: '请选择数据列' }"
      @update:model-value="pickColumn"
    />
  </div>
  <DtNotice v-if="tablesFailure" intent="warning" icon="alert-triangle">
    台账列表加载失败：{{ tablesFailure }}。现有绑定不受影响。
  </DtNotice>
  <DtNotice v-else-if="columnsFailure" intent="warning" icon="alert-triangle">
    台账列加载失败：{{ columnsFailure }}。现有绑定不受影响。
  </DtNotice>
</template>
