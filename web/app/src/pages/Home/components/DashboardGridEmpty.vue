<script setup lang="ts">
/** @fileoverview 大屏网格为空或无搜索结果时的空状态视图。 */

import { computed } from 'vue'
import { PERMISSION_CODES } from '@dt/contracts'
import { DtButton, DtEmpty } from '@dt/ui'

import PermGuard from '@/components/PermGuard.vue'

const props = defineProps<{
  /** 当前搜索关键词。 */
  search: string
  /** 当前用户是否具备大屏管理权限。 */
  canManage: boolean
}>()

const emit = defineEmits<{ create: []; import: [] }>()

const MANAGE_CODES = [PERMISSION_CODES.dashboardManage] // 大屏管理权限码

const isSearching = computed(() => props.search.trim() !== '')

const view = computed(() =>
  isSearching.value
    ? {
        icon: 'search',
        title: '未找到匹配的大屏',
        hint: `当前项目中没有名称包含「${props.search.trim()}」的大屏。`,
      }
    : {
        icon: 'layout-grid',
        title: '暂无大屏',
        hint: props.canManage
          ? '可通过空白画布、复制大屏或使用模板创建大屏。'
          : '当前项目暂无大屏，请联系管理员创建。',
      },
)
</script>

<template>
  <DtEmpty
    :icon="view.icon"
    :title="view.title"
    :hint="view.hint"
    data-test="dashboard-grid-empty"
  >
    <PermGuard v-if="!isSearching" :codes="MANAGE_CODES">
      <div class="flex flex-wrap items-center justify-center gap-2">
        <DtButton
          size="sm"
          icon="plus"
          data-test="empty-create-dashboard"
          @click="emit('create')"
        >
          新建大屏
        </DtButton>
        <DtButton
          size="sm"
          variant="soft"
          icon="upload"
          data-test="empty-import-dashboard"
          @click="emit('import')"
        >
          导入 JSON
        </DtButton>
      </div>
    </PermGuard>
  </DtEmpty>
</template>
