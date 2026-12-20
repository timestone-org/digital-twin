<script setup lang="ts">
/** @fileoverview 新建、重命名、删除工作流文件夹及选择移动目标。 */
import { DtButton, DtIcon, DtInput, DtModal, DtNotice } from '@dt/ui'
import { computed, nextTick, ref, useId, useTemplateRef, watch } from 'vue'

import type {
  WorkflowFolder,
  WorkflowFolderOperation,
} from '../scripts/pipelineFolderTree'
import {
  folderPath,
  indexFolders,
  visibleFolderRows,
} from '../scripts/pipelineFolderTree'

const props = defineProps<{
  operation: WorkflowFolderOperation | null
  folders: readonly WorkflowFolder[]
  busy: boolean
  error: string
}>()
const emit = defineEmits<{
  close: []
  save: [name: string]
  move: [folderId: string | null]
  remove: []
}>()

const name = ref('')
const filter = ref('')
const destination = ref<string | null | undefined>(undefined)
const nameForm = useTemplateRef<HTMLFormElement>('name-form')
const formId = useId()
const kind = computed(() => props.operation?.kind)
const foldersById = computed(() => indexFolders(props.folders))

const title = computed(() => {
  const operation = props.operation
  switch (operation?.kind) {
    case 'create':
      return operation.parentId === null ? '新建文件夹' : '新建子文件夹'
    case 'rename':
      return '重命名文件夹'
    case 'remove':
      return '删除文件夹'
    case 'move':
      return '移动工作流'
    default:
      return ''
  }
})

const parentPath = computed(() => {
  const operation = props.operation
  if (operation?.kind !== 'create' || operation.parentId === null) return ''
  return folderPath(foldersById.value, operation.parentId)
    .map((folder) => folder.name)
    .join(' / ')
})

const source = computed(() =>
  props.operation?.kind === 'move' ? props.operation.sourceFolderId : undefined,
)
const destinations = computed(() => {
  const search = filter.value.trim().toLocaleLowerCase()
  return visibleFolderRows(props.folders, () => true)
    .map(({ folder }) => ({
      folder,
      parent: folderPath(foldersById.value, folder.parent_id)
        .map((ancestor) => ancestor.name)
        .join(' / '),
    }))
    .filter(({ folder, parent }) =>
      `${parent} ${folder.name}`.toLocaleLowerCase().includes(search),
    )
})
const showUnfiled = computed(() => '未归类'.includes(filter.value.trim()))
const hasNewName = computed(
  () =>
    name.value.trim() !== '' &&
    (props.operation?.kind !== 'rename' ||
      name.value.trim() !== props.operation.folder.name),
)
const dirty = computed(
  () => hasNewName.value || destination.value !== undefined,
)

watch(
  () => props.operation,
  (operation) => {
    name.value = operation?.kind === 'rename' ? operation.folder.name : ''
    filter.value = ''
    destination.value = undefined
  },
  { immediate: true },
)
watch(nameForm, async (form) => {
  if (form === null) return
  await nextTick()
  nameForm.value?.querySelector('input')?.focus()
})

/**
 * 更新目标文件夹搜索关键词并清空当前已选目标。
 * @param value 搜索关键词
 */
function updateFilter(value: string): void {
  filter.value = value
  destination.value = undefined
}

/** 非忙碌状态下请求关闭弹窗。 */
function close(): void {
  if (!props.busy) emit('close')
}

/** 校验文件夹名称并提交保存请求。 */
function save(): void {
  if (!props.busy && hasNewName.value) emit('save', name.value.trim())
}

/** 在已选择目标位置时提交移动请求。 */
function move(): void {
  if (!props.busy && destination.value !== undefined)
    emit('move', destination.value)
}
</script>

<template>
  <DtModal
    :model-value="operation !== null"
    :title="title"
    :width="kind === 'move' ? '34rem' : '29rem'"
    :dirty="dirty"
    :close-on-backdrop="!busy"
    @update:model-value="close"
  >
    <DtNotice
      v-if="error"
      class="folder-dialog__error"
      intent="danger"
      icon="alert-circle"
    >
      {{ error }}
    </DtNotice>

    <form
      v-if="kind === 'create' || kind === 'rename'"
      :id="formId"
      ref="name-form"
      class="folder-dialog__form"
      @submit.prevent="save"
    >
      <p v-if="parentPath" class="folder-dialog__location">
        <DtIcon name="folder-open" :size="16" />
        <span>上级文件夹 · {{ parentPath }}</span>
      </p>
      <DtInput
        v-model="name"
        label="文件夹名称"
        placeholder="输入文件夹名称"
        :maxlength="96"
        :disabled="busy"
        required
      />
    </form>

    <div v-else-if="operation?.kind === 'remove'" class="folder-dialog__form">
      <p class="folder-dialog__location">
        <DtIcon name="folder" :size="17" /><strong>{{
          operation.folder.name
        }}</strong>
      </p>
      <p class="folder-dialog__description">
        只能删除空文件夹。删除后无法恢复此文件夹。
      </p>
    </div>

    <div v-else-if="operation?.kind === 'move'" class="folder-dialog__form">
      <p class="folder-dialog__description">
        为选中的 {{ operation.count }} 条工作流选择一个目标文件夹。
      </p>
      <DtInput
        :model-value="filter"
        type="search"
        placeholder="搜索目标文件夹"
        aria-label="搜索目标文件夹"
        :disabled="busy"
        @update:model-value="updateFilter"
      >
        <template #leading><DtIcon name="search" :size="16" /></template>
      </DtInput>
      <div class="folder-dialog__choices" role="group" aria-label="目标文件夹">
        <DtButton
          v-if="showUnfiled"
          class="folder-dialog__choice"
          variant="ghost"
          intent="neutral"
          :class="{ 'is-selected': destination === null }"
          :aria-pressed="destination === null"
          aria-label="未归类"
          :disabled="busy || source === null"
          @click="destination = null"
        >
          <DtIcon name="folder" :size="17" />
          <span class="folder-dialog__choice-name">未归类</span>
          <small v-if="source === null">当前位置</small>
          <DtIcon v-else-if="destination === null" name="check" :size="15" />
        </DtButton>
        <DtButton
          v-for="{ folder, parent } in destinations"
          :key="folder.id"
          class="folder-dialog__choice"
          variant="ghost"
          intent="neutral"
          :class="{ 'is-selected': destination === folder.id }"
          :aria-pressed="destination === folder.id"
          :aria-label="folder.name"
          :aria-description="parent || undefined"
          :disabled="busy || source === folder.id"
          @click="destination = folder.id"
        >
          <DtIcon
            :name="destination === folder.id ? 'folder-open' : 'folder'"
            :size="17"
          />
          <span class="folder-dialog__choice-name">
            <span>{{ folder.name }}</span>
            <small v-if="parent" :title="parent">{{ parent }}</small>
          </span>
          <small v-if="source === folder.id">当前位置</small>
          <DtIcon
            v-else-if="destination === folder.id"
            name="check"
            :size="15"
          />
        </DtButton>
        <p
          v-if="!showUnfiled && destinations.length === 0"
          class="folder-dialog__empty"
        >
          没有匹配的文件夹
        </p>
      </div>
    </div>

    <template #footer>
      <DtButton
        variant="ghost"
        intent="neutral"
        :disabled="busy"
        @click="close"
      >
        取消
      </DtButton>
      <DtButton
        v-if="kind === 'create' || kind === 'rename'"
        :form="formId"
        type="submit"
        :disabled="!hasNewName"
        :loading="busy"
      >
        {{ kind === 'create' ? '创建文件夹' : '保存名称' }}
      </DtButton>
      <DtButton
        v-else-if="kind === 'remove'"
        intent="danger"
        :loading="busy"
        @click="emit('remove')"
      >
        删除文件夹
      </DtButton>
      <DtButton
        v-else-if="kind === 'move'"
        :disabled="destination === undefined"
        :loading="busy"
        @click="move"
      >
        移动
      </DtButton>
    </template>
  </DtModal>
</template>

<style scoped lang="scss">
.folder-dialog {
  &__form {
    display: grid;
    gap: 0.875rem;
  }

  &__error {
    margin-bottom: 0.875rem;
  }

  &__location {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    margin: 0;
    padding: 0.625rem 0.75rem;
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-md);
    background: var(--surface-sunken);
    color: var(--text-secondary);
    font-size: var(--font-size-compact);
    overflow-wrap: anywhere;

    svg {
      flex-shrink: 0;
    }
  }

  &__description {
    margin: 0;
    color: var(--text-secondary);
    font-size: var(--font-size-body);
  }

  &__choices {
    display: grid;
    gap: 0.25rem;
    max-height: 15rem;
    overflow-y: auto;
    padding: 0.375rem;
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-md);
    background: var(--surface-sunken);
  }

  &__choice {
    min-width: 0;
    min-height: 2.5rem;
    height: auto;
    justify-content: flex-start;
    padding-block: 0.375rem;

    :deep(.dt-btn__label) {
      display: flex;
      flex: 1;
      align-items: center;
      gap: 0.625rem;
      min-width: 0;
    }

    svg {
      flex-shrink: 0;
    }

    small {
      color: var(--text-secondary);
      font-size: var(--font-size-caption);
      font-weight: 400;
    }

    &.is-selected {
      border-color: var(--border-default);
      background: rgba(var(--accent-primary-rgb), 0.14);
      color: var(--accent-primary);
    }
  }

  &__choice-name {
    display: grid;
    flex: 1;
    gap: 0.2rem;
    min-width: 0;
    line-height: 1.3;
    text-align: start;

    > * {
      overflow: hidden;
      text-overflow: ellipsis;
    }
  }

  &__empty {
    margin: 0;
    padding: 0.75rem;
    color: var(--text-secondary);
    font-size: var(--font-size-compact);
  }
}
</style>
