<script setup lang="ts">
/** @fileoverview 连接参数键值编辑器，支持增删编辑并检测重复参数名。 */
import { computed, ref, watch } from 'vue'
import {
  DtButton,
  DtEmpty,
  DtIcon,
  DtInput,
  DtIconButton,
  DtNotice,
} from '@dt/ui'

const props = defineProps<{ modelValue: Record<string, string> }>()
const emit = defineEmits<{
  'update:modelValue': [value: Record<string, string>]
  'update:duplicated': [keys: string[]]
}>()

/** 连接参数编辑行模型。 */
interface Row {
  /** 行唯一标识。 */
  id: number
  key: string
  value: string
}

const rows = ref<Row[]>([])
let lastId = 0
/**
 * 创建带唯一标识的键值编辑行。
 * @param key 参数名
 * @param value 参数值
 */
function rowOf(key: string, value: string): Row {
  lastId += 1
  return { id: lastId, key, value }
}

watch(
  () => props.modelValue,
  (next) => {
    const incoming = Object.entries(next).map(([key, value]) => ({
      key,
      value,
    }))
    if (JSON.stringify(incoming) !== JSON.stringify(toEntries(rows.value))) {
      rows.value = incoming.map((one) => rowOf(one.key, one.value))
    }
  },
  { immediate: true, deep: true },
)

/**
 * 过滤空键并将编辑行转换为键值条目列表。
 * @param current 当前编辑行列表
 */
function toEntries(current: Row[]): { key: string; value: string }[] {
  return current
    .filter((row) => row.key.trim() !== '')
    .map((row) => ({ key: row.key.trim(), value: row.value }))
}

const duplicated = computed(() => {
  const seen = new Set<string>()
  const twice = new Set<string>()
  for (const { key } of toEntries(rows.value)) {
    if (seen.has(key)) twice.add(key)
    seen.add(key)
  }
  return [...twice]
})

watch(
  duplicated,
  (next) => {
    emit('update:duplicated', [...next])
  },
  { immediate: true },
)

/** 无重复键时向上游同步连接参数对象。 */
function publish(): void {
  if (duplicated.value.length > 0) return
  const out: Record<string, string> = {}
  for (const row of toEntries(rows.value)) out[row.key] = row.value
  emit('update:modelValue', out)
}

/** 追加一行空白参数编辑项。 */
function add(): void {
  rows.value = [...rows.value, rowOf('', '')]
}

/**
 * 移除指定标识的参数行并同步结果。
 * @param id 目标行标识
 */
function remove(id: number): void {
  rows.value = rows.value.filter((row) => row.id !== id)
  publish()
}

const isEmpty = computed(() => rows.value.length === 0)
</script>

<template>
  <div class="flex flex-col gap-2">
    <DtEmpty v-if="isEmpty" size="inline" title="暂无连接参数" />
    <DtNotice v-if="duplicated.length > 0" intent="danger" icon="alert-circle">
      参数名「{{ duplicated.join('、') }}」重复。请修正参数名称后再应用修改。
    </DtNotice>
    <div v-for="row in rows" :key="row.id" class="flex items-center gap-2">
      <DtInput
        v-model="row.key"
        class="w-40 font-mono"
        size="sm"
        placeholder="参数名"
        @blur="publish"
      />
      <DtInput
        v-model="row.value"
        class="flex-1 font-mono"
        size="sm"
        placeholder="取值"
        @blur="publish"
      />
      <DtButton
        variant="ghost"
        size="sm"
        aria-label="删除这一行"
        @click="remove(row.id)"
      >
        <DtIcon name="trash" :size="14" />
      </DtButton>
    </div>
    <div>
      <DtIconButton
        variant="outline"
        size="sm"
        intent="primary"
        icon="plus"
        label="添加参数"
        @click="add"
      />
    </div>
  </div>
</template>
