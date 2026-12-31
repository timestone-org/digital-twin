<script setup lang="ts">
/** @fileoverview 工作流目录、固定视图和文件夹行操作。 */
import type { DtMenuItem } from '@dt/contracts'
import {
  DtButton,
  DtCard,
  DtDropdownMenu,
  DtIcon,
  DtIconButton,
  DtNotice,
  DtSpinner,
  DtTag,
} from '@dt/ui'
import { computed, useId, watch } from 'vue'

import type { WorkflowFolder } from '../scripts/pipelineFolderTree'
import {
  folderPath,
  indexFolders,
  visibleFolderRows,
} from '../scripts/pipelineFolderTree'

const props = defineProps<{
  folders: readonly WorkflowFolder[]
  view: string
  allCount?: number | undefined
  unfiledCount?: number | undefined
  canManage: boolean
  disabled?: boolean | undefined
  loading?: boolean | undefined
  error?: string | undefined
}>()
const emit = defineEmits<{
  select: [view: string]
  create: [parentId: string | null]
  rename: [folder: WorkflowFolder]
  remove: [folder: WorkflowFolder]
  retry: []
}>()

const expanded = defineModel<ReadonlySet<string>>('expanded', {
  default: () => new Set<string>(),
})
const foldersById = computed(() => indexFolders(props.folders))
const rows = computed(() =>
  visibleFolderRows(props.folders, (id) => expanded.value.has(id)),
)
const titleId = useId()
const fixedViews = computed(() => [
  { id: 'all', name: '全部工作流', icon: 'layers', count: props.allCount },
  { id: 'unfiled', name: '未归类', icon: 'folder', count: props.unfiledCount },
])

watch(
  [() => props.view, foldersById],
  ([view, folders]) => {
    const ancestors = folderPath(folders, view).slice(0, -1)
    if (ancestors.every(({ id }) => expanded.value.has(id))) return
    expanded.value = new Set([
      ...expanded.value,
      ...ancestors.map(({ id }) => id),
    ])
  },
  { immediate: true },
)

/**
 * 切换指定文件夹的展开状态。
 * @param id 文件夹标识
 */
function toggle(id: string): void {
  const next = new Set(expanded.value)
  if (!next.delete(id)) next.add(id)
  expanded.value = next
}

/**
 * 生成指定文件夹的操作菜单项列表。
 * @param folder 目标文件夹
 * @param hasChildren 是否包含子文件夹
 */
function folderMenu(
  folder: WorkflowFolder,
  hasChildren: boolean,
): readonly DtMenuItem[] {
  const notEmpty = hasChildren || (folder.workflow_count ?? 0) > 0
  return [
    { value: 'create', label: '新建子文件夹', icon: 'plus' },
    { value: 'rename', label: '重命名', icon: 'pencil' },
    {
      value: 'remove',
      label: notEmpty ? '删除文件夹（需先清空）' : '删除文件夹',
      icon: 'trash',
      disabled: notEmpty,
      danger: true,
    },
  ]
}

/**
 * 分发文件夹行操作菜单事件。
 * @param folder 目标文件夹
 * @param item 被选中的菜单项
 */
function folderAction(folder: WorkflowFolder, item: DtMenuItem): void {
  switch (item.value) {
    case 'create':
      emit('create', folder.id)
      break
    case 'rename':
      emit('rename', folder)
      break
    case 'remove':
      emit('remove', folder)
      break
  }
}
</script>

<template>
  <DtCard class="workflow-folders-card" padding="sm" :aria-labelledby="titleId">
    <template #header>
      <h2 :id="titleId" class="workflow-folders-card__title">
        <DtIcon name="folder" :size="16" />
        文件夹
      </h2>
    </template>
    <template v-if="canManage" #actions>
      <DtButton
        icon="plus"
        aria-label="新建文件夹"
        size="sm"
        variant="ghost"
        :disabled="disabled"
        @click="emit('create', null)"
      >
        新建
      </DtButton>
    </template>
    <nav class="workflow-folders" aria-label="工作流文件夹">
      <ul class="workflow-folders__views">
        <li v-for="item in fixedViews" :key="item.id">
          <DtButton
            variant="ghost"
            intent="neutral"
            size="sm"
            class="workflow-folders__select workflow-folders__fixed"
            :class="{ 'is-current': view === item.id }"
            :aria-label="item.name"
            :aria-description="
              item.count === undefined ? undefined : `${item.count} 条工作流`
            "
            :aria-current="view === item.id ? 'page' : undefined"
            :disabled="disabled"
            @click="emit('select', item.id)"
          >
            <DtIcon :name="item.icon" :size="16" />
            <span class="workflow-folders__name">{{ item.name }}</span>
            <DtTag
              v-if="item.count !== undefined"
              class="workflow-folders__count"
              :intent="view === item.id ? 'primary' : 'neutral'"
            >
              {{ item.count }}
            </DtTag>
          </DtButton>
        </li>
      </ul>

      <div v-if="error" class="workflow-folders__feedback">
        <DtNotice intent="danger">{{ error }}</DtNotice>
        <DtButton variant="ghost" size="sm" @click="emit('retry')">
          重试
        </DtButton>
      </div>
      <div
        v-else-if="loading && rows.length === 0"
        class="workflow-folders__feedback"
      >
        <DtSpinner :size="20" label="正在加载文件夹" />
      </div>
      <div v-else-if="rows.length === 0" class="workflow-folders__empty">
        <DtIcon name="folder" :size="19" />
        <span>暂无文件夹</span>
      </div>
      <ul v-else class="workflow-folders__tree">
        <li
          v-for="{ folder, depth, hasChildren } in rows"
          :key="folder.id"
          class="workflow-folders__row"
          :class="{ 'is-current': folder.id === view }"
          :style="{ '--workflow-folder-depth': depth }"
        >
          <DtIconButton
            v-if="hasChildren"
            class="workflow-folders__toggle"
            :icon="expanded.has(folder.id) ? 'chevron-down' : 'chevron-right'"
            :label="`${expanded.has(folder.id) ? '收起' : '展开'} ${folder.name}`"
            :aria-expanded="expanded.has(folder.id)"
            @click="toggle(folder.id)"
          />
          <span v-else class="workflow-folders__toggle" aria-hidden="true" />
          <DtButton
            variant="ghost"
            intent="neutral"
            size="sm"
            class="workflow-folders__select"
            :aria-label="folder.name"
            :aria-description="
              folder.workflow_count === undefined
                ? undefined
                : `${folder.workflow_count} 条工作流`
            "
            :aria-current="view === folder.id ? 'page' : undefined"
            :disabled="disabled"
            @click="emit('select', folder.id)"
          >
            <DtIcon
              :name="
                view === folder.id || expanded.has(folder.id)
                  ? 'folder-open'
                  : 'folder'
              "
              :size="16"
            />
            <span class="workflow-folders__name" :title="folder.name">{{
              folder.name
            }}</span>
            <DtTag
              v-if="folder.workflow_count !== undefined"
              class="workflow-folders__count"
              :intent="view === folder.id ? 'primary' : 'neutral'"
            >
              {{ folder.workflow_count }}
            </DtTag>
          </DtButton>
          <DtDropdownMenu
            v-if="canManage"
            :items="folderMenu(folder, hasChildren)"
            :label="`${folder.name}的文件夹操作`"
            size="sm"
            :disabled="disabled"
            @select="folderAction(folder, $event)"
          />
        </li>
      </ul>
    </nav>
  </DtCard>
</template>

<style scoped lang="scss">
.workflow-folders-card {
  display: flex;
  min-width: 0;
  min-height: 0;
  flex-direction: column;

  &__title {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    min-height: var(--ctl-h-sm);
    margin: 0;
    color: var(--text-title);
    font-family: var(--font-display);
    font-size: var(--font-size-section);
    font-weight: 600;
    line-height: var(--line-height-heading);
  }
}

.workflow-folders {
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: auto;
  padding: 0.125rem;

  &__views,
  &__tree {
    display: grid;
    gap: 0.375rem;
    padding: 0;
    margin: 0;
    list-style: none;
  }

  &__views + * {
    margin-top: 0.75rem;
    padding-top: 0.75rem;
    border-top: 1px solid var(--border-subtle);
  }

  &__row {
    display: flex;
    align-items: center;
    min-width: 0;
    margin-inline-start: min(
      calc(var(--workflow-folder-depth) * 0.75rem),
      3rem
    );
  }

  &__row,
  &__fixed {
    position: relative;
    min-height: 2.375rem;
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-md);
    background: color-mix(in srgb, var(--surface-sunken) 40%, transparent);

    &:hover,
    &:focus-within {
      border-color: var(--border-default);
      background: rgba(var(--accent-primary-rgb), 0.05);
    }

    &.is-current {
      border-color: rgba(var(--accent-primary-rgb), 0.5);
      background: rgba(var(--accent-primary-rgb), 0.1);
      color: var(--text-title);

      &::before {
        position: absolute;
        top: 50%;
        inset-inline-start: 0;
        width: 2px;
        height: 1.25rem;
        border-radius: var(--radius-pill);
        background: var(--accent-primary);
        transform: translateY(-50%);
        content: '';
        pointer-events: none;
      }
    }
  }

  &__select {
    flex: 1;
    min-width: 0;
    justify-content: flex-start;
    padding-inline: 0.25rem 0.4rem;
    font-weight: 500;

    :deep(.dt-btn__label) {
      display: flex;
      align-items: center;
      flex: 1;
      gap: 0.5rem;
      min-width: 0;
    }

    :deep(svg) {
      flex-shrink: 0;
    }
  }

  &__fixed {
    width: 100%;
    padding-inline: 0.625rem;
  }

  &__row.is-current &__select {
    color: var(--text-title);
  }

  &__toggle {
    flex: 0 0 1.625rem;
    width: 1.625rem;
  }

  &__name {
    flex: 1;
    overflow: hidden;
    text-align: start;
    text-overflow: ellipsis;
  }

  &__count {
    flex: none;
    font-variant-numeric: tabular-nums;
  }

  &__feedback,
  &__empty {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.625rem;
    color: var(--text-secondary);
    font-size: var(--font-size-compact);
  }

  &__feedback {
    flex-wrap: wrap;
  }
}
</style>
