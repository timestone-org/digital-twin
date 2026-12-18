<script setup lang="ts">
/** @fileoverview 层级图顶栏项目动作：保存状态、新建、导入导出、保存与项目菜单按宽收纳。 */
import type { DtMenuItem, DtToolbarItem } from '@dt/contracts'
import { DtButton, DtFilePicker, DtIcon, DtToolbar } from '@dt/ui'
import { computed, useTemplateRef } from 'vue'
import type { useHierarchySaving } from '../scripts/useHierarchySaving'

const props = defineProps<{
  saving: ReturnType<typeof useHierarchySaving>
  status: string
  hasProject: boolean
  canEdit: boolean
  busy: boolean
  maxWidth?: number | undefined
}>()

const emit = defineEmits<{
  create: []
  import: [files: File[]]
  downloadTemplate: []
  save: []
  action: [item: DtMenuItem]
}>()

const importHost = useTemplateRef<HTMLElement>('importHost')

const projectActions = computed<DtMenuItem[]>(() => [
  { value: 'history', label: '历史版本', icon: 'layers' },
  ...(props.canEdit
    ? [
        { value: 'duplicate', label: '复制', icon: 'copy' },
        { value: 'remove', label: '删除项目', icon: 'trash', danger: true },
      ]
    : []),
])

const toolbarItems = computed<DtToolbarItem[]>(() => {
  const items: DtToolbarItem[] = []
  if (props.canEdit) {
    items.push(
      {
        id: 'create',
        label: '新建项目',
        icon: 'plus',
        priority: 1,
        pinned: true,
        group: '项目',
        disabled: props.busy,
        minWidth: 96,
      },
      {
        id: 'import',
        label: '导入配置',
        icon: 'upload',
        priority: 2,
        group: '项目文件',
        disabled: props.busy,
        minWidth: 96,
      },
      {
        id: 'downloadTemplate',
        label: '下载 Excel 模板',
        icon: 'download',
        priority: 3,
        group: '项目文件',
        disabled: props.busy,
        minWidth: 132,
      },
    )
  }
  // 将原生项目操作合并进同一溢出入口，避免顶栏同时出现两个更多按钮
  for (const menuItem of projectActions.value) {
    items.push({
      id: `project:${menuItem.value}`,
      label: menuItem.label,
      icon: menuItem.icon,
      danger: menuItem.danger,
      disabled: !props.hasProject || props.busy,
      overflowOnly: true,
      group: '项目操作',
    })
  }
  return items
})

function openImportPicker(): void {
  if (props.busy) return
  importHost.value
    ?.querySelector<HTMLInputElement>('input[type="file"]')
    ?.click()
}

function onOverflowSelect(item: DtToolbarItem): void {
  if (item.id === 'create') {
    emit('create')
  } else if (item.id === 'import') {
    openImportPicker()
  } else if (item.id === 'downloadTemplate') {
    emit('downloadTemplate')
  } else if (item.id.startsWith('project:')) {
    const value = item.id.slice('project:'.length)
    const found = projectActions.value.find((entry) => entry.value === value)
    if (found !== undefined) emit('action', found)
  }
}
</script>

<template>
  <DtToolbar
    label="层级图项目操作"
    more-label="项目操作"
    :items="toolbarItems"
    :max-width="maxWidth"
    @select="onOverflowSelect"
  >
    <template v-if="hasProject" #start>
      <span
        class="save-status"
        role="status"
        :data-pending="saving.dirty.value"
        :data-error="!!saving.error.value"
      >
        <DtIcon
          :name="
            saving.error.value
              ? 'alert-circle'
              : saving.dirty.value
                ? 'pencil'
                : 'check'
          "
          :size="14"
        />
        <span>{{ canEdit ? status : '只读模式' }}</span>
      </span>
    </template>

    <template #item-create>
      <DtButton
        size="sm"
        aria-label="新建项目"
        title="新建项目"
        :disabled="busy"
        variant="outline"
        @click="emit('create')"
      >
        <template #leading><DtIcon name="plus" :size="14" /></template>
        新建项目
      </DtButton>
    </template>

    <template #item-import>
      <DtButton
        size="sm"
        variant="outline"
        intent="neutral"
        icon="upload"
        aria-label="导入配置"
        title="导入配置"
        :disabled="busy"
        @click="openImportPicker"
      >
        导入配置
      </DtButton>
    </template>

    <template #item-downloadTemplate>
      <DtButton
        size="sm"
        variant="outline"
        icon="download"
        aria-label="下载 Excel 模板"
        title="下载 Excel 模板"
        :disabled="busy"
        @click="emit('downloadTemplate')"
      >
        下载 Excel 模板
      </DtButton>
    </template>

    <template v-if="canEdit" #end>
      <!-- 编辑会自动保存：只有还没存下的改动时才用主色催一下 -->
      <DtButton
        aria-label="保存"
        title="保存"
        size="sm"
        :variant="saving.dirty.value ? 'solid' : 'outline'"
        :disabled="!hasProject || busy || saving.saving.value"
        @click="emit('save')"
      >
        <template #leading><DtIcon name="save" :size="14" /></template>
        保存
      </DtButton>
    </template>
  </DtToolbar>

  <!-- 隐藏挂载文件选择器：无论「导入配置」在顶栏还是溢出面板都能复用同一输入节点 -->
  <span v-if="canEdit" ref="importHost" class="sr-only">
    <DtFilePicker
      label="导入配置"
      accept=".json,.xlsx"
      size="sm"
      :disabled="busy"
      @select="emit('import', $event)"
    >
      <template #default>
        <span />
      </template>
    </DtFilePicker>
  </span>
</template>

<style scoped lang="scss">
.save-status {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: var(--font-size-caption);
  color: var(--state-success-on-surface);
  white-space: nowrap;
}

.save-status[data-pending='true'] {
  color: var(--state-warning-on-surface);
}

.save-status[data-error='true'] {
  color: var(--state-danger-on-surface);
}
</style>
