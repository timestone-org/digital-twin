<script setup lang="ts">
/**
 * @fileoverview 权限目录只读页面，支持按关键词检索权限码并在表格与卡片视图间切换。
 */
import { computed, onMounted, ref } from 'vue'
import type { DtSegmentedOption, PermissionCatalog } from '@dt/contracts'
import { DtIcon, DtInput, DtPageState, DtSegmented } from '@dt/ui'

import PermissionGroupCard from './components/PermissionGroupCard.vue'

import { fetchPermissionCatalog } from '@/api/auth'
import { AppShell } from '@/components/layout'
import { describeError } from '@/composables/useAsyncList'
import { useViewMode } from '@/composables/useViewMode'
import { useAuthStore } from '@/stores/auth'

// 权限目录展示模式选项
const VIEW_OPTIONS: readonly DtSegmentedOption[] = [
  { value: 'table', label: '表格视图', icon: 'table', iconOnly: true },
  { value: 'card', label: '卡片视图', icon: 'layout-grid', iconOnly: true },
]

const auth = useAuthStore()

const catalog = ref<PermissionCatalog | null>(null)
const loading = ref(false)
const error = ref<string | null>(null)
const keyword = ref('')
const view = useViewMode('system-permissions')

const groups = computed(() => {
  const query = keyword.value.trim().toLowerCase()
  const source = catalog.value?.groups ?? []
  if (!query) return source
  return source
    .map((group) => ({
      ...group,
      items: group.items.filter(
        (item) =>
          item.code.toLowerCase().includes(query) ||
          item.name.toLowerCase().includes(query),
      ),
    }))
    .filter((group) => group.items.length > 0)
})

const held = computed(() => auth.permissions)

/** 加载权限目录数据。 */
async function load(): Promise<void> {
  loading.value = true
  error.value = null
  try {
    catalog.value = await fetchPermissionCatalog()
  } catch (caught) {
    error.value = describeError(caught)
  } finally {
    loading.value = false
  }
}

onMounted(() => {
  void load()
})
</script>

<template>
  <AppShell title="权限目录" subtitle="系统权限码及其来源（只读）">
    <div class="flex h-full min-h-0 flex-col gap-4">
      <div class="flex min-h-0 flex-1 flex-col gap-3">
        <div class="flex flex-wrap items-center gap-3">
          <DtInput
            v-model="keyword"
            class="w-72"
            size="sm"
            placeholder="搜索权限码或名称"
          >
            <template #leading><DtIcon name="search" :size="14" /></template>
          </DtInput>
          <DtSegmented
            v-model="view"
            class="ml-auto"
            :options="VIEW_OPTIONS"
            aria-label="切换展示方式"
          />
        </div>

        <div class="flex min-h-0 flex-1 flex-col justify-center">
          <DtPageState
            :loading="loading"
            :error="error"
            :empty="groups.length === 0"
            empty-hint="没有匹配的权限码"
            @retry="load()"
          >
            <div
              class="flex h-full min-h-0 flex-col gap-5 overflow-y-auto pr-1"
            >
              <PermissionGroupCard
                v-for="group in groups"
                :key="group.code"
                :title="group.label"
                :items="group.items"
                :view="view"
                :held="held"
              />
            </div>
          </DtPageState>
        </div>
      </div>
    </div>
  </AppShell>
</template>
