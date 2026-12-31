<script setup lang="ts">
/**
 * @fileoverview 节点专属配置面板，展示配置预设、校验提示与分组配置表单。
 */
import type {
  ConfigField,
  ConfigPreset,
  DashboardNodePayload,
  ModuleManifest,
} from '@dt/contracts'
import { resolveModuleConfig } from '@dt/runtime'
import {
  DtButton,
  DtDisclosure,
  DtEmpty,
  DtNotice,
  DtSelect,
  DtTooltip,
} from '@dt/ui'
import { computed, nextTick, provide, ref } from 'vue'

import type { ConfigPath } from '@/features/dashboard/configPath'
import { bindingConfigIssues } from '@/features/dashboard/moduleConfigIssues'
import {
  activePresetIds,
  CONFIG_FORM_ROOT,
  formGroups,
  presetHelp,
} from '@/features/dashboard/configForm'
import ConfigFormField from '@/features/dashboard/controls/ConfigFormField.vue'
import PresetGallery from './PresetGallery.vue'
import SubEditorEntry from './SubEditorEntry.vue'

const props = defineProps<{
  node: DashboardNodePayload
  manifest: ModuleManifest | undefined
}>()

const emit = defineEmits<{
  config: [path: ConfigPath, value: unknown, isContinuous: boolean]
  preset: [preset: ConfigPreset]
}>()

const resolved = computed<Record<string, unknown>>(() =>
  resolveModuleConfig(props.manifest, props.node.configJson),
)

const groups = computed(() =>
  formGroups(props.manifest?.configSchema ?? [], resolved.value),
)
const panel = ref<HTMLElement | null>(null)
const jumpBar = ref<HTMLElement | null>(null)
const openByGroup = ref(new Map<string, boolean>())
const groupOptions = computed(() =>
  groups.value.map(({ title }) => ({ label: title, value: title })),
)
const SHORT_FORM_GROUPS = 4 // 无需显示分组跳转栏的最大分组数

/**
 * 展开指定分组并定位到其标题。
 * @param title 分组标题
 */
async function jumpToGroup(title: string): Promise<void> {
  openByGroup.value.set(title, true)
  await nextTick()
  const host = panel.value
  if (!host || !jumpBar.value) return
  const sections = host.querySelectorAll<HTMLDetailsElement>(
    ':scope > details[data-config-group]',
  )
  const section = Array.from(sections).find(
    (one) => one.dataset.configGroup === title,
  )
  const summary = section?.querySelector('summary')
  if (!summary) return
  summary.focus({ preventScroll: true })
  const offset =
    summary.getBoundingClientRect().top -
    jumpBar.value.getBoundingClientRect().bottom
  host.scrollTo({ top: host.scrollTop + offset })
}
provide(
  CONFIG_FORM_ROOT,
  computed(() => ({
    schema: props.manifest?.configSchema ?? [],
    configs: [resolved.value],
  })),
)

const presets = computed<readonly ConfigPreset[]>(
  () => props.manifest?.configPresets ?? [],
)

const validationErrors = computed<readonly string[]>(() => [
  ...bindingConfigIssues(props.node.bindings),
  ...(props.manifest?.validateConfig?.(resolved.value) ?? []),
  ...(props.manifest?.validateBindings?.(resolved.value, props.node.bindings) ??
    []),
])

const activePresets = computed(() =>
  activePresetIds(presets.value, resolved.value),
)

const subEditor = computed(() => props.manifest?.subEditor ?? null)
const subEditorSummary = computed(
  () =>
    props.manifest?.subEditorSummary?.(resolved.value, props.node.bindings) ??
    [],
)

/**
 * 提交指定配置字段的新值。
 * @param field 字段定义
 * @param value 新值
 * @param live 是否为连续调整
 */
function writeField(field: ConfigField, value: unknown, live: boolean): void {
  emit('config', [field.key], value, live)
}

/**
 * 判断字段是否使用子编辑器入口。
 * @param field 字段定义
 */
function isSubEditorField(field: ConfigField): boolean {
  return subEditor.value?.configKey === field.key
}

/**
 * 生成配置预设的说明文本。
 * @param preset 配置预设
 */
function presetHelpText(preset: ConfigPreset): string | undefined {
  return presetHelp(preset, props.manifest?.contentKeys ?? [])
}
</script>

<template>
  <div
    ref="panel"
    class="dt-prop flex h-full min-h-0 min-w-0 flex-col gap-2 overflow-y-auto pr-1"
  >
    <DtEmpty
      v-if="groups.length === 0 && presets.length === 0"
      icon="settings"
      title="无专属配置"
      hint="请在“通用”页调整基础外观。"
    />

    <template v-else>
      <div
        v-if="groups.length > SHORT_FORM_GROUPS"
        ref="jumpBar"
        class="dt-prop__jump"
      >
        <DtSelect
          model-value=""
          size="sm"
          aria-label="跳到配置分组"
          :options="groupOptions"
          :display="{
            searchable: true,
            placeholder: '跳到配置分组',
            searchPlaceholder: '搜索分组名称',
          }"
          @update:model-value="jumpToGroup"
        />
      </div>
      <DtNotice
        v-if="validationErrors.length > 0"
        intent="danger"
        icon="alert-triangle"
      >
        {{ validationErrors.join('；') }}
      </DtNotice>

      <PresetGallery
        v-if="manifest?.showPresetThumbnails && presets.length"
        :manifest="manifest"
        :presets="presets"
        :config="resolved"
        :active="activePresets"
        @select="emit('preset', $event)"
      />
      <section v-else-if="presets.length > 0" class="flex flex-wrap gap-1.5">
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
            @click="emit('preset', preset)"
          >
            {{ preset.label }}
          </DtButton>
        </DtTooltip>
      </section>

      <DtDisclosure
        v-for="(group, position) in groups"
        :key="group.title"
        class="dt-config-section"
        :title="group.title"
        :data-config-group="group.title"
        :open="openByGroup.get(group.title)"
        :default-open="groups.length <= SHORT_FORM_GROUPS || position < 2"
        @update:open="openByGroup.set(group.title, $event)"
      >
        <div class="dt-config-grid">
          <template v-for="field in group.fields" :key="field.key">
            <SubEditorEntry
              v-if="isSubEditorField(field) && subEditor !== null"
              class="dt-config-grid__wide"
              :data-config-key="field.key"
              :data-config-type="field.type"
              :sub-editor="subEditor"
              :summary="subEditorSummary"
              :value="resolved[field.key]"
            />
            <ConfigFormField
              v-else
              :field="field"
              :value="resolved[field.key]"
              :depth="0"
              @update="(value, live) => writeField(field, value, live)"
            />
          </template>
        </div>
      </DtDisclosure>
    </template>
  </div>
</template>

<style scoped lang="scss">
.dt-prop__jump {
  position: sticky;
  z-index: var(--z-sticky);
  top: 0;
  flex: none;
  background: var(--surface-base);
}
</style>
