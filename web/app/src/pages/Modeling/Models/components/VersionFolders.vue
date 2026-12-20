<script setup lang="ts">
/** @fileoverview 查找和管理模型文件夹，并移动模型版本。 */
import type {
  ModelingVersionFolder,
  ModelingVersionSummary,
} from '@dt/contracts'
import { PERMISSION_CODES } from '@dt/contracts'
import {
  DtButton,
  DtInput,
  DtModal,
  DtPagination,
  DtSpinner,
  useToast,
} from '@dt/ui'
import { computed, ref, watch } from 'vue'

import {
  listModelingVersionFolders,
  saveModelingVersionFolder,
  updateModelingVersion,
} from '@/api/modeling'
import PermGuard from '@/components/PermGuard.vue'
import { describeError, useAsyncList } from '@/composables/useAsyncList'

const props = defineProps<{
  folderId: string | null | undefined
  folderLabel: string
  version: ModelingVersionSummary | null
  isDisabled: boolean
}>()
const emit = defineEmits<{
  filter: [id: string | null | undefined, label: string]
  moved: []
  closeMove: []
}>()
const browsing = ref(false)
const visible = computed(() => browsing.value || props.version !== null)
const toast = useToast()
const page = useAsyncList(listModelingVersionFolders, 12)
const editing = ref<ModelingVersionFolder | 'new' | null>(null)
const name = ref('')
const busy = ref(false)
const error = ref('')

watch(visible, (open) => {
  if (open) void page.reloadFromFirstPage()
  editing.value = null
  error.value = ''
})

/** 关闭文件夹弹窗或结束移动操作。 */
function close(): void {
  if (busy.value) return
  browsing.value = false
  if (props.version !== null) emit('closeMove')
}

/** 清除文件夹筛选条件并关闭弹窗。 */
function clearFilter(): void {
  emit('filter', undefined, '全部模型')
  close()
}

/**
 * 进入新建或重命名文件夹的编辑状态。
 * @param folder 目标文件夹或新建标记
 */
function edit(folder: ModelingVersionFolder | 'new'): void {
  editing.value = folder
  name.value = folder === 'new' ? '' : folder.name
  error.value = ''
}

/** 保存新建或修改后的文件夹名称。 */
async function save(): Promise<void> {
  if (busy.value || name.value.trim() === '' || editing.value === null) return
  busy.value = true
  error.value = ''
  try {
    const identity = editing.value === 'new' ? undefined : editing.value.id
    const saved = await saveModelingVersionFolder(name.value.trim(), identity)
    if (props.folderId === saved.id) emit('filter', saved.id, saved.name)
    editing.value = null
    toast.success('文件夹已保存')
    await page.reload()
  } catch (caught) {
    error.value = describeError(caught)
  } finally {
    busy.value = false
  }
}

/**
 * 选择文件夹用于筛选列表或移动模型版本。
 * @param id 目标文件夹标识，为空表示未归类或移出文件夹
 * @param label 文件夹显示名称
 */
async function pick(id: string | null, label: string): Promise<void> {
  if (busy.value || props.isDisabled) return
  if (props.version === null) {
    emit('filter', id, label)
    close()
    return
  }
  const versionId = props.version.id
  busy.value = true
  error.value = ''
  try {
    await updateModelingVersion(versionId, { folder_id: id })
    toast.success(id === null ? '模型已移出文件夹' : '模型已移入文件夹')
    emit('moved')
    emit('closeMove')
  } catch (caught) {
    error.value = describeError(caught)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <DtButton
    size="sm"
    :variant="props.folderId !== undefined ? 'soft' : 'outline'"
    :intent="props.folderId !== undefined ? 'primary' : 'neutral'"
    aria-label="模型文件夹"
    :disabled="props.isDisabled"
    @click="browsing = true"
  >
    文件夹 · {{ props.folderLabel }}
  </DtButton>
  <DtModal
    :model-value="visible"
    :title="props.version === null ? '模型文件夹' : '移动模型到文件夹'"
    width="32rem"
    @update:model-value="close"
  >
    <div class="flex flex-col gap-3">
      <p v-if="props.version" class="text-text-secondary">
        {{ props.version.name }}
      </p>
      <p v-if="error" role="alert">{{ error }}</p>
      <form
        v-if="editing !== null"
        class="flex flex-col gap-3"
        @submit.prevent="void save()"
      >
        <DtInput
          v-model="name"
          label="文件夹名称"
          aria-label="文件夹名称"
          :maxlength="128"
          required
        />
        <div class="flex gap-2">
          <DtButton
            type="submit"
            :disabled="name.trim() === ''"
            :loading="busy"
          >
            保存文件夹
          </DtButton>
          <DtButton variant="ghost" :disabled="busy" @click="editing = null">
            返回列表
          </DtButton>
        </div>
      </form>
      <template v-else>
        <div class="flex flex-wrap gap-2">
          <DtButton
            v-if="props.version === null"
            variant="soft"
            @click="clearFilter"
          >
            全部模型
          </DtButton>
          <DtButton
            variant="soft"
            :disabled="busy"
            @click="void pick(null, '未归类')"
          >
            {{ props.version === null ? '未归类' : '移出文件夹' }}
          </DtButton>
          <PermGuard :codes="[PERMISSION_CODES.modelingPublish]">
            <DtButton :disabled="busy || props.isDisabled" @click="edit('new')">
              新建文件夹
            </DtButton>
          </PermGuard>
        </div>
        <DtSpinner v-if="page.loading.value" label="正在读取文件夹" />
        <div v-else-if="page.error.value" class="flex items-center gap-2">
          <p role="alert">{{ page.error.value }}</p>
          <DtButton variant="ghost" @click="void page.reload()">重试</DtButton>
        </div>
        <p
          v-else-if="page.items.value.length === 0"
          class="text-text-secondary"
        >
          暂无文件夹
        </p>
        <ul v-else class="flex flex-col gap-1">
          <li
            v-for="folder in page.items.value"
            :key="folder.id"
            class="flex items-center justify-between gap-2"
          >
            <DtButton
              variant="ghost"
              :disabled="busy"
              @click="void pick(folder.id, folder.name)"
            >
              {{ folder.name }}
            </DtButton>
            <PermGuard
              v-if="props.version === null"
              :codes="[PERMISSION_CODES.modelingPublish]"
            >
              <DtButton
                size="sm"
                variant="ghost"
                :disabled="busy || props.isDisabled"
                @click="edit(folder)"
              >
                重命名文件夹
              </DtButton>
            </PermGuard>
          </li>
        </ul>
        <DtPagination
          v-if="
            page.total.value > page.pager.value.size ||
            page.pager.value.page > 1
          "
          v-bind="page.pager.value"
          :size-options="[page.pager.value.size]"
          :disabled="page.loading.value || busy"
          aria-label="模型文件夹分页"
          @update:page="void page.goToPage($event)"
        />
      </template>
    </div>
  </DtModal>
</template>
