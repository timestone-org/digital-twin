<script setup lang="ts">
/** @fileoverview 当前项目工具条，提供项目摘要、大屏搜索及项目设置、导入与新建入口。 */
import { computed } from 'vue'
import { PERMISSION_CODES } from '@dt/contracts'
import { DtButton, DtIcon, DtInput, DtIconButton } from '@dt/ui'

import type { ProjectSummary } from '@/api/dashboardWire'
import PermGuard from '@/components/PermGuard.vue'

const props = defineProps<{
  project: ProjectSummary | null
  /** 当前项目下大屏总数。 */
  total: number
  listed: number
  search: string
  page?: number
  matches?: number
  busy?: boolean
  failed?: boolean
}>()

const emit = defineEmits<{
  'update:search': [keyword: string]
  submit: []
  settings: []
  import: []
  create: []
}>()

// 项目设置入口所需权限码
const SETTINGS_CODES = [
  PERMISSION_CODES.dashboardEdit,
  PERMISSION_CODES.dashboardManage,
]
const MANAGE_CODES = [PERMISSION_CODES.dashboardManage] // 管理操作所需权限码

const summary = computed(() => {
  if (props.failed) return '大屏数量暂不可用'
  if (props.busy) return '正在加载大屏…'
  if (props.search.trim() && props.matches !== undefined)
    return `匹配 ${props.matches} / 全部 ${props.project?.dashboardCount ?? props.total}`
  if ((props.page ?? 1) > 1)
    return `${props.total} 个大屏 · 第 ${props.page} 页`
  const hidden = props.total - props.listed
  const scale = `${props.total} 个大屏`
  return hidden > 0 ? `${scale}（已列出前 ${props.listed} 个）` : scale
})
</script>

<template>
  <header class="flex flex-wrap items-center justify-between gap-3">
    <div class="min-w-0 grow basis-52">
      <h2
        :title="project?.name"
        class="dt-glow-text truncate font-display text-xl font-bold tracking-wide"
      >
        {{ project?.name ?? '—' }}
      </h2>
      <p
        class="mt-1 truncate text-xs text-text-disabled"
        :title="project?.description ?? undefined"
      >
        <span class="text-text-secondary">{{ summary }}</span>
        <span v-if="project?.description">· {{ project.description }}</span>
      </p>
    </div>

    <div class="flex max-w-full flex-wrap items-center gap-2">
      <DtInput
        class="w-56"
        size="sm"
        :model-value="search"
        placeholder="搜索当前项目的大屏"
        aria-label="搜索当前项目的大屏"
        data-test="dashboard-search"
        @enter="emit('submit')"
        @update:model-value="emit('update:search', $event)"
      >
        <template #leading><DtIcon name="search" :size="14" /></template>
        <template v-if="search !== ''" #trailing>
          <DtButton
            size="sm"
            variant="ghost"
            intent="neutral"
            icon="close"
            aria-label="清空搜索"
            data-test="clear-search"
            @click="emit('update:search', '')"
          />
        </template>
      </DtInput>

      <PermGuard :codes="SETTINGS_CODES" mode="any">
        <DtIconButton
          size="sm"
          variant="ghost"
          intent="neutral"
          :disabled="project === null"
          data-test="open-project-settings"
          icon="settings"
          label="设置"
          @click="emit('settings')"
        />
      </PermGuard>

      <PermGuard :codes="MANAGE_CODES">
        <DtButton
          size="sm"
          variant="outline"
          :disabled="project === null"
          data-test="open-import"
          intent="neutral"
          icon="upload"
          @click="emit('import')"
          >导入</DtButton
        >
        <DtButton
          size="sm"
          :disabled="project === null"
          data-test="open-new-dashboard"
          variant="solid"
          intent="primary"
          icon="plus"
          @click="emit('create')"
          >新建大屏</DtButton
        >
      </PermGuard>
    </div>
  </header>
</template>
