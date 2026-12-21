<script setup lang="ts">
/** @fileoverview 层级图顶栏项目动作：保存状态、新建、导入导出、保存与项目菜单按宽收纳。 */
import type { DtMenuItem, DtToolbarItem } from '@dt/contracts'
import { DtButton, DtFilePicker, DtIcon, DtTag, DtToolbar } from '@dt/ui'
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

const statusKind = computed<
  'readonly' | 'error' | 'saving' | 'pending' | 'saved'
>(() => {
  if (!props.canEdit) return 'readonly'
  if (props.saving.error.value) return 'error'
  if (props.saving.saving.value) return 'saving'
  if (props.saving.dirty.value || props.status !== '已保存') return 'pending'
  return 'saved'
})

const isSavePrimary = computed(
  () =>
    props.hasProject &&
    (props.saving.dirty.value ||
      Boolean(props.saving.error.value) ||
      props.status === '节点内容待应用'),
)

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

/** 打开文件选择框以导入配置。 */
function openImportPicker(): void {
  if (props.busy) return
  importHost.value
    ?.querySelector<HTMLInputElement>('input[type="file"]')
    ?.click()
}

/**
 * 响应溢出菜单项选择并分发对应项目操作。
 * @param item 选中的工具栏项
 */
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
    :key="hasProject ? 'open' : 'empty'"
    class="hierarchy-actions"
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
        aria-live="polite"
        :data-pending="saving.dirty.value"
        :data-error="!!saving.error.value"
      >
        <DtTag v-if="statusKind === 'readonly'" size="sm" intent="neutral">
          只读模式
        </DtTag>
        <DtTag v-else-if="statusKind === 'error'" size="sm" intent="danger">
          <DtIcon name="alert-circle" :size="12" />
          <span>{{ status }}</span>
        </DtTag>
        <DtTag v-else-if="statusKind === 'saving'" size="sm" intent="info">
          <DtIcon name="refresh-cw" :size="12" spin />
          <span>{{ status }}</span>
        </DtTag>
        <DtTag v-else-if="statusKind === 'pending'" size="sm" intent="warning">
          <span
            class="save-status__dot save-status__dot--warning"
            aria-hidden="true"
          />
          <span>{{ status }}</span>
        </DtTag>
        <span v-else class="save-status__saved">
          <span
            class="save-status__dot save-status__dot--saved"
            aria-hidden="true"
          />
          <span>{{ status }}</span>
        </span>
      </span>
    </template>

    <template #item-create>
      <DtButton
        size="sm"
        aria-label="新建项目"
        title="新建项目"
        :disabled="busy"
        :variant="isSavePrimary ? 'outline' : 'solid'"
        intent="primary"
        icon="plus"
        @click="emit('create')"
      >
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
        intent="neutral"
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
      <DtButton
        aria-label="保存"
        title="保存"
        size="sm"
        icon="save"
        :loading="saving.saving.value"
        :variant="isSavePrimary ? 'solid' : 'outline'"
        :intent="isSavePrimary ? 'primary' : 'neutral'"
        :disabled="!hasProject || busy || saving.saving.value"
        @click="emit('save')"
      >
        保存
      </DtButton>
    </template>
  </DtToolbar>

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
  flex: none;
  align-items: center;
  white-space: nowrap;

  &__saved {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 20px;
    padding: 0 8px;
    border: 1px solid transparent;
    border-radius: var(--radius-pill);
    color: var(--text-secondary);
    font-size: var(--font-size-caption);
    line-height: 1.4;
    white-space: nowrap;
  }

  &__dot {
    flex: none;
    width: 6px;
    height: 6px;
    border-radius: var(--radius-pill);

    &--saved {
      background: rgba(var(--state-success-rgb), 0.75);
    }

    &--warning {
      background: var(--state-warning);
    }
  }
}
</style>
