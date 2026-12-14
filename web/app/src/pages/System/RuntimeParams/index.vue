<script setup lang="ts">
/** @fileoverview 按权限浏览部署参数，编辑使用各模块共用的参数表单。 */
import { computed, ref, onUnmounted, watch } from 'vue'
import type { RuntimeParamItem, RuntimeParamSection } from '@dt/contracts'
import { DtButton, DtCheckbox, DtInput, DtPageState } from '@dt/ui'
import { AppShell } from '@/components/layout'
import RuntimeParamsDialog from '@/components/runtime/RuntimeParamsDialog.vue'
import ParameterTable from './components/ParameterTable.vue'
import { runtimeGroups } from '@/config/runtimeGroups'
import { useAuthStore } from '@/stores/auth'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { listRuntimeParams } from '@/api/runtimeParams'

const auth = useAuthStore()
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
const custom = computed(() => rows.value.filter((row) => row.overridden).length)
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
      [row.label, row.envName, row.hint].some((text) =>
        text.toLowerCase().includes(term),
      ),
  )
})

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
    },
    fail: (caught) => {
      error.value = caught instanceof Error ? caught.message : '参数读取失败'
    },
    settled: () => {
      loading.value = false
    },
  })
}
function edit(key = ''): void {
  focusKey.value = key
  editing.value = true
}
function onDialogToggle(open: boolean): void {
  editing.value = open
  if (!open) void load()
}
watch(
  active,
  () => {
    query.value = ''
    overridesOnly.value = false
    editing.value = false
    void load()
  },
  { immediate: true },
)
onUnmounted(() => raced.cancel())
</script>
<template>
  <AppShell
    title="运行参数"
    subtitle="未自定义的参数跟随部署环境，恢复默认后继续跟随"
  >
    <template #sidebar>
      <nav
        aria-label="参数分组"
        class="flex h-full flex-col gap-1 overflow-auto p-3"
      >
        <p class="mx-3 my-2 text-xs text-text-secondary">业务模块</p>
        <button
          v-for="group in groups"
          :key="group.section"
          type="button"
          class="flex w-full cursor-pointer items-center justify-between rounded-md px-3 py-2.5 text-left text-sm hover:bg-surface-sunken"
          :class="
            active?.section === group.section
              ? 'bg-surface-sunken font-semibold text-accent-on-surface'
              : 'text-text-secondary'
          "
          :aria-current="active?.section === group.section ? 'page' : undefined"
          @click="section = group.section"
        >
          {{ group.label
          }}<span v-if="active?.section === group.section" aria-hidden="true"
            >›</span
          >
        </button>
      </nav>
    </template>
    <section v-if="active" class="flex h-full min-h-0 flex-col gap-3">
      <header class="flex items-start justify-between gap-5">
        <div>
          <h2 class="m-0 flex items-center gap-3 text-lg font-semibold">
            {{ active.label }} · {{ rows.length }} 项 · {{ custom }} 项自定义
          </h2>
          <p class="mt-1 mb-0 text-sm leading-relaxed text-text-secondary">
            {{ active.intro }}
          </p>
        </div>
        <DtButton
          v-if="canEdit"
          icon="settings"
          class="shrink-0"
          @click="edit()"
          >编辑参数</DtButton
        >
      </header>
      <div class="flex items-center gap-4">
        <div class="w-80">
          <DtInput
            v-model="query"
            aria-label="搜索本组参数"
            placeholder="搜索本组参数或环境变量"
          />
        </div>
        <DtCheckbox v-model="overridesOnly" label="仅看自定义" />
      </div>
      <DtPageState
        :loading="loading"
        :error="error"
        :empty="!loading && !error && !visible.length"
        empty-title="没有匹配的参数"
        @retry="load"
      >
        <ParameterTable :items="visible" :can-edit="canEdit" @edit="edit" />
      </DtPageState>
      <RuntimeParamsDialog
        v-if="editing"
        :model-value="editing"
        :section="active.section"
        :title="active.label + '运行参数'"
        :intro="active.intro"
        :focus-key="focusKey"
        @update:model-value="onDialogToggle"
      />
    </section>
  </AppShell>
</template>
