<script setup lang="ts">
/**
 * @fileoverview 多选同类型节点时的批量配置表单，提供预设应用与共有字段的批量编辑入口。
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

/**
 * 向上转发批量配置项变更事件。
 * @param path 配置字段路径
 * @param value 新的配置值
 * @param isContinuous 是否为连续拖动产生的中间值
 */
function forwardConfig(
  path: ConfigPath,
  value: unknown,
  isContinuous: boolean,
): void {
  emit('config', path, value, isContinuous)
}

/**
 * 获取配置预设的悬浮说明文案。
 * @param preset 目标配置预设
 */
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
