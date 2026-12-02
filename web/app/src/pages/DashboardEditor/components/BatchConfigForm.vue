<script setup lang="ts">
/**
 * @fileoverview 多选同类型时的批量配置：预设条 + 交集字段表单，一改写到全体选中。
 * 控件按注册表派发、零模块特化；交集与混合值判定在 features/dashboard/batchConfig.ts。
 */
import type {
  ConfigPreset,
  DashboardNodePayload,
  ModuleManifest,
} from '@dt/contracts'
import { resolveModuleConfig } from '@dt/runtime'
import { DtButton, DtHelpTip, DtTooltip } from '@dt/ui'
import { computed, provide } from 'vue'

import { batchConfigGroups } from '@/features/dashboard/batchConfig'
import {
  activePresetIds,
  CONFIG_FORM_ROOT,
  presetHelp,
} from '@/features/dashboard/configForm'
import type { ConfigPath } from '@/features/dashboard/configPath'
import BatchFieldRow from './BatchFieldRow.vue'

const props = defineProps<{
  nodes: readonly DashboardNodePayload[]
  /** 主选中（选中集末位）：混合字段展示它的值。 */
  primary: DashboardNodePayload | null
  manifest: ModuleManifest | undefined
}>()

const emit = defineEmits<{
  config: [path: ConfigPath, value: unknown, isContinuous: boolean]
  preset: [preset: ConfigPreset]
}>()

const presets = computed<readonly ConfigPreset[]>(
  () => props.manifest?.configPresets ?? [],
)

// 「生效中」按主选中的 resolved 判定（无主选中退回首个）：混合选择时亮的是它的状态
const activePresets = computed(() => {
  const base = props.primary ?? props.nodes[0] ?? null
  if (base === null) return new Set<string>()
  return activePresetIds(
    presets.value,
    resolveModuleConfig(props.manifest, base.configJson),
  )
})

const groups = computed(() =>
  batchConfigGroups(props.nodes, props.primary, props.manifest),
)
provide(
  CONFIG_FORM_ROOT,
  computed(() => ({
    schema: props.manifest?.configSchema ?? [],
    configs: props.nodes.map((node) =>
      resolveModuleConfig(props.manifest, node.configJson),
    ),
  })),
)

function forwardConfig(
  path: ConfigPath,
  value: unknown,
  isContinuous: boolean,
): void {
  emit('config', path, value, isContinuous)
}

function presetHelpText(preset: ConfigPreset): string | undefined {
  return presetHelp(preset, props.manifest?.contentKeys ?? [])
}
</script>

<template>
  <div class="dt-batch flex min-w-0 flex-col gap-4">
    <h3 class="dt-batch__heading">
      批量配置
      <DtHelpTip
        label="批量配置说明"
        text="只显示所有选中节点都能编辑的字段。「混合」表示当前值不同。修改对象中的一项只统一该项，列表和 JSON 按整项替换。"
      />
    </h3>
    <section v-if="presets.length > 0" class="flex flex-wrap gap-1.5">
      <DtTooltip
        v-for="preset in presets"
        :key="preset.id"
        v-slot="{ describedby }"
        :content="presetHelpText(preset)"
      >
        <DtButton
          size="sm"
          :pressed="activePresets.has(preset.id)"
          :aria-describedby="describedby"
          :data-test="`batch-preset-${preset.id}`"
          @click="emit('preset', preset)"
        >
          {{ preset.label }}
        </DtButton>
      </DtTooltip>
    </section>

    <section v-for="group in groups" :key="group.title" class="dt-config-grid">
      <h4 class="dt-batch__heading dt-config-grid__wide">{{ group.title }}</h4>
      <BatchFieldRow
        v-for="state in group.fields"
        :key="state.field.key"
        :state="state"
        @config="forwardConfig"
      />
    </section>

    <p
      v-if="groups.length === 0 && presets.length === 0"
      class="m-0 text-2xs text-text-disabled"
    >
      这一类模块没有可批量修改的配置项。
    </p>
  </div>
</template>

<style scoped lang="scss">
.dt-batch__heading {
  display: flex;
  align-items: center;
  gap: 4px;
  margin: 0;
  color: var(--text-disabled);
  font-size: var(--font-size-caption);
  letter-spacing: 0.08em;
}
</style>
