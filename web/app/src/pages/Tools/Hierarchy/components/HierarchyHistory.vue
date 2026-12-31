<script setup lang="ts">
/** @fileoverview 层级图最近保存版本的查看与恢复。 */
import { computed } from 'vue'
import { DtButton, DtDataView, DtModal, DtTag } from '@dt/ui'
import type { HierarchyVersion, DtDataColumn } from '@dt/contracts'
import { formatDateTime } from '@/utils/datetime'

const props = defineProps<{
  modelValue: boolean
  versions: HierarchyVersion[]
  readonly: boolean
  currentRevision?: number | undefined
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  restore: [revision: number]
}>()

const rows = computed(() =>
  props.versions.map((version) => ({
    ...version,
    id: String(version.revision),
    time: formatDateTime(version.created_at),
  })),
)

// 历史版本表格列定义
const COLUMNS: readonly DtDataColumn[] = [
  { key: 'revision', label: '版本', width: '9rem', card: 'title' },
  { key: 'time', label: '保存时间' },
  {
    key: 'actions',
    label: '操作',
    width: '8.5rem',
    align: 'right',
    card: 'actions',
  },
]

// 历史版本空态提示配置
const EMPTY = {
  icon: 'layers',
  title: '暂无保存版本',
  hint: '每次成功保存层级图都会生成一条可恢复的不可变快照。',
}
</script>

<template>
  <DtModal
    :model-value="modelValue"
    title="最近 50 个保存版本"
    description="恢复历史版本会先保存当前内容并生成新版本，原有记录不会丢失。"
    width="44rem"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <div class="flex h-96 flex-col">
      <DtDataView
        class="min-h-0 flex-1"
        view="table"
        :columns="COLUMNS"
        :rows="rows"
        :empty="EMPTY"
        :layout="{ minWidth: '0', fixedLayout: true, toggle: false }"
      >
        <template #cell-revision="{ row }">
          <div class="flex items-center gap-1.5">
            <DtTag size="sm" mono>v{{ row.revision }}</DtTag>
            <DtTag
              v-if="currentRevision === row.revision"
              size="sm"
              intent="info"
            >
              当前
            </DtTag>
          </div>
        </template>
        <template #cell-time="{ row }">
          <span class="text-xs tabular-nums text-text-secondary">
            {{ row.time }}
          </span>
        </template>
        <template #cell-actions="{ row }">
          <DtButton
            v-if="!readonly"
            size="sm"
            variant="ghost"
            intent="primary"
            icon="undo"
            @click="emit('restore', row.revision)"
          >
            恢复此版本
          </DtButton>
        </template>
      </DtDataView>
    </div>

    <template #footer>
      <DtButton
        variant="ghost"
        intent="neutral"
        @click="emit('update:modelValue', false)"
      >
        关闭
      </DtButton>
    </template>
  </DtModal>
</template>
