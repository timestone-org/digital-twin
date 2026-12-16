<script setup lang="ts">
/** @fileoverview 系统运行参数统一配置页：主从分栏切换模块，表格/卡片查看与弹窗编辑。 */
import { computed, onUnmounted, ref, watch } from 'vue'
import type { RuntimeParamItem, RuntimeParamSection } from '@dt/contracts'
import { DtButton, DtCard, DtEmpty, DtResizableLayout, DtTag } from '@dt/ui'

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

const PANES = [
  { id: 'groups', label: '业务模块', size: 1, minSize: 220 },
  { id: 'params', label: '参数配置', size: 3, minSize: 320 },
]

const auth = useAuthStore()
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

    <div class="flex h-full min-h-0 flex-col gap-4">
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
