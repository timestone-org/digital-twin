<script setup lang="ts">
/** @fileoverview 系统运行参数统一配置页，支持按业务模块浏览、跨模块检索与编辑运行参数。 */
import { computed, onUnmounted, ref, watch } from 'vue'
import type { RuntimeParamItem, RuntimeParamSection } from '@dt/contracts'
import {
  DtButton,
  DtCard,
  DtEmpty,
  DtIcon,
  DtInput,
  DtNotice,
  DtResizableLayout,
  DtTag,
  useToast,
} from '@dt/ui'

import { listRuntimeParams } from '@/api/runtimeParams'
import { AppShell } from '@/components/layout'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { useViewMode } from '@/composables/useViewMode'
import { runtimeGroups } from '@/config/runtimeGroups'
import { useAuthStore } from '@/stores/auth'
import GroupHeader from './components/GroupHeader.vue'
import ModuleSidebar from './components/ModuleSidebar.vue'
import ParameterDataView from './components/ParameterDataView.vue'
import RuntimeParamsDialog from './components/RuntimeParamsDialog.vue'

/** 跨模块运行参数检索命中项。 */
interface GlobalParamHit {
  section: RuntimeParamSection
  groupLabel: string
  item: RuntimeParamItem
}

// 主从分栏布局配置
const PANES = [
  { id: 'groups', label: '业务模块', size: 1, minSize: 220 },
  { id: 'params', label: '参数配置', size: 3, minSize: 320 },
]

const auth = useAuthStore()
const toast = useToast()
const view = useViewMode('system-runtime-params')
const groups = computed(() =>
  runtimeGroups.filter((group) => auth.can([group.permission])),
)
const section = ref<RuntimeParamSection>()
const active = computed(
  () =>
    groups.value.find((group) => group.section === section.value) ??
    groups.value[0],
)
const rows = ref<RuntimeParamItem[]>([])
const loading = ref(false)
const error = ref<string | null>(null)
const query = ref('')
const overridesOnly = ref(false)
const editing = ref(false)
const focusKey = ref('')
const raced = useRacedFetch()
const globalRaced = useRacedFetch()
const globalQuery = ref('')
const globalLoading = ref(false)
const globalError = ref<string | null>(null)
const globalCache = ref<
  Partial<Record<RuntimeParamSection, RuntimeParamItem[]>>
>({})
const pendingSectionQuery = ref<string | null>(null)

const customCount = computed(
  () => rows.value.filter((row) => row.overridden).length,
)
const canEdit = computed(
  () =>
    rows.value.length > 0 &&
    rows.value.every((row) => auth.can([row.writeCode])),
)
const visible = computed(() => {
  const term = query.value.trim().toLowerCase()
  return rows.value.filter(
    (row) =>
      (!overridesOnly.value || row.overridden) &&
      (term === '' ||
        [row.label, row.envName, row.hint].some((text) =>
          text.toLowerCase().includes(term),
        )),
  )
})

const globalHits = computed<GlobalParamHit[]>(() => {
  const term = globalQuery.value.trim().toLowerCase()
  if (term === '') return []
  const hits: GlobalParamHit[] = []
  for (const group of groups.value) {
    const items = globalCache.value[group.section] ?? []
    for (const item of items) {
      if (
        [group.label, item.label, item.envName, item.hint].some((text) =>
          text.toLowerCase().includes(term),
        )
      ) {
        hits.push({ section: group.section, groupLabel: group.label, item })
      }
    }
  }
  return hits
})

/** 加载尚未检索过的业务模块运行参数。 */
async function ensureGlobalIndex(): Promise<void> {
  const missing = groups.value.filter(
    (group) => globalCache.value[group.section] === undefined,
  )
  if (missing.length === 0) {
    globalError.value = null
    return
  }
  globalLoading.value = true
  globalError.value = null
  await globalRaced.run(
    (signal) =>
      Promise.all(
        missing.map(async (group) => {
          try {
            return {
              group,
              items: await listRuntimeParams(group.section, signal),
            }
          } catch {
            return { group, items: null }
          }
        }),
      ),
    {
      ok: (entries) => {
        const next = { ...globalCache.value }
        const failedLabels: string[] = []
        for (const entry of entries) {
          if (entry.items !== null) {
            next[entry.group.section] = entry.items
          } else {
            failedLabels.push(entry.group.label)
          }
        }
        globalCache.value = next
        if (failedLabels.length > 0) {
          const message = `跨模块参数加载失败（${failedLabels.join('、')}），请稍后重试。`
          globalError.value = message
          toast.error(message)
        }
      },
      fail: () => undefined,
      settled: () => {
        globalLoading.value = false
      },
    },
  )
}

/**
 * 跳转到跨模块检索命中的参数项。
 * @param hit 命中的参数项信息
 */
function jumpToHit(hit: GlobalParamHit): void {
  globalQuery.value = ''
  if (active.value?.section === hit.section) {
    query.value = hit.item.label
    overridesOnly.value = false
    return
  }
  pendingSectionQuery.value = hit.item.label
  section.value = hit.section
}

/** 加载当前选中业务模块的运行参数。 */
async function load(): Promise<void> {
  raced.cancel()
  const selected = active.value
  rows.value = []
  error.value = null
  if (!selected) return
  loading.value = true
  await raced.run((signal) => listRuntimeParams(selected.section, signal), {
    ok: (items) => {
      rows.value = items
      globalCache.value = { ...globalCache.value, [selected.section]: items }
    },
    fail: (caught) => {
      error.value = caught instanceof Error ? caught.message : '参数读取失败'
    },
    settled: () => {
      loading.value = false
    },
  })
}

/**
 * 打开运行参数编辑弹窗。
 * @param key 需要聚焦定位的参数键名
 */
function edit(key = ''): void {
  focusKey.value = key
  editing.value = true
}

/**
 * 处理编辑弹窗开关状态变化，关闭时刷新参数列表。
 * @param open 弹窗是否打开
 */
function onDialogToggle(open: boolean): void {
  editing.value = open
  if (!open) void load()
}

watch(globalQuery, (value) => {
  if (value.trim() !== '') void ensureGlobalIndex()
})

watch(
  active,
  () => {
    query.value = pendingSectionQuery.value ?? ''
    pendingSectionQuery.value = null
    overridesOnly.value = false
    editing.value = false
    void load()
  },
  { immediate: true },
)

onUnmounted(() => {
  raced.cancel()
  globalRaced.cancel()
})
</script>

<template>
  <AppShell
    title="运行参数"
    subtitle="统一查看与调整各业务模块的运行期配置 · 未自定义的参数跟随部署环境"
  >
    <template #actions>
      <DtButton
        v-if="active && canEdit"
        size="sm"
        variant="solid"
        intent="primary"
        icon="pencil"
        @click="edit()"
      >
        编辑参数
      </DtButton>
      <DtTag v-else-if="active && rows.length > 0 && !loading" size="sm">
        只读
      </DtTag>
    </template>

    <div class="flex h-full min-h-0 flex-col gap-3">
      <div
        v-if="active && groups.length > 1"
        class="relative shrink-0"
        data-test="runtime-global-search"
      >
        <div class="flex flex-wrap items-center gap-2">
          <DtInput
            v-model="globalQuery"
            class="w-96 max-w-full"
            size="sm"
            type="search"
            aria-label="跨模块搜索运行参数"
            placeholder="跨模块搜索全部参数名、环境变量或说明…"
            data-test="runtime-global-search-input"
          >
            <template #leading><DtIcon name="search" :size="14" /></template>
          </DtInput>
          <span
            v-if="globalQuery.trim() !== ''"
            class="text-xs text-text-secondary"
          >
            {{
              globalLoading
                ? '正在检索全部业务模块…'
                : globalError !== null && globalHits.length === 0
                  ? '跨模块检索失败'
                  : `跨模块匹配 ${globalHits.length} 项`
            }}
          </span>
        </div>
        <div
          v-if="globalQuery.trim() !== '' && !globalLoading"
          class="mt-2 max-h-56 overflow-y-auto rounded-md border border-border-subtle bg-surface-panel p-2 shadow-sm"
          data-test="runtime-global-search-results"
        >
          <DtNotice
            v-if="globalError !== null"
            class="mb-2 last:mb-0"
            intent="danger"
            icon="alert-circle"
            data-test="runtime-global-search-error"
          >
            {{ globalError }}
          </DtNotice>
          <p
            v-if="globalHits.length === 0 && globalError === null"
            class="m-0 px-2 py-2 text-xs text-text-disabled"
          >
            全部模块中均未找到与「{{ globalQuery.trim() }}」匹配的参数。
          </p>
          <ul
            v-else-if="globalHits.length > 0"
            class="m-0 flex list-none flex-col gap-1 p-0"
          >
            <li
              v-for="hit in globalHits"
              :key="`${hit.section}:${hit.item.key}`"
            >
              <button
                type="button"
                class="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-accent-primary/10"
                data-test="runtime-global-hit"
                @click="jumpToHit(hit)"
              >
                <span class="truncate font-medium text-text-primary">{{
                  hit.item.label
                }}</span>
                <code
                  class="min-w-0 flex-1 truncate font-mono text-2xs text-accent-secondary"
                >
                  {{ hit.item.envName }}
                </code>
                <DtTag size="sm" class="shrink-0">{{ hit.groupLabel }}</DtTag>
              </button>
            </li>
          </ul>
        </div>
      </div>

      <DtCard
        v-if="!active"
        class="flex min-h-0 flex-1 flex-col justify-center"
      >
        <DtEmpty
          icon="settings"
          title="暂无可查看的运行参数"
          hint="当前账号缺少各业务模块的查看权限，请联系管理员授权。"
        />
      </DtCard>

      <DtResizableLayout
        v-else
        class="min-h-0 flex-1"
        :panes="PANES"
        :stack-at="1000"
        storage-key="dt.system.runtime-params.layout"
      >
        <template #groups>
          <aside
            class="flex h-full min-h-0 min-w-0 flex-col"
            aria-label="业务模块"
          >
            <ModuleSidebar
              :groups="groups"
              :active-section="active.section"
              @select="section = $event"
            />
          </aside>
        </template>

        <template #params>
          <section class="flex h-full min-h-0 min-w-0 flex-col gap-4">
            <GroupHeader
              :group="active"
              :total-count="rows.length"
              :custom-count="customCount"
              :loading="loading"
              :has-error="error !== null"
              @refresh="load"
            />
            <ParameterDataView
              v-model:view="view"
              v-model:query="query"
              v-model:overrides-only="overridesOnly"
              :items="visible"
              :total-count="rows.length"
              :loading="loading"
              :error="error"
              :can-edit="canEdit"
              @edit="edit"
              @retry="load"
            />
          </section>
        </template>
      </DtResizableLayout>
    </div>

    <RuntimeParamsDialog
      v-if="editing && active"
      :model-value="editing"
      :section="active.section"
      :title="`${active.label}运行参数`"
      :intro="active.intro"
      :focus-key="focusKey"
      @update:model-value="onDialogToggle"
    />
  </AppShell>
</template>
