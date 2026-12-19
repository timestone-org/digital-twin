<script setup lang="ts">
/**
 * @fileoverview v2 模型特效方案的大屏运行态能力配置：外壳透视、快捷工况预设与推荐观察视角。
 */
import {
  DtButton,
  DtDisclosure,
  DtIconButton,
  DtInput,
  DtNumberInput,
  DtSwitch,
  DtTag,
} from '@dt/ui'
import { ref } from 'vue'

import type {
  DraftCameraPreset,
  DraftScenarioPreset,
  DraftSchemeExtras,
  DraftXrayConfig,
} from '../scripts/modelEffectComposer'

const props = defineProps<{
  modelValue: DraftSchemeExtras
  nodeNames: readonly string[]
  simVars: Readonly<Record<string, number>>
}>()

const emit = defineEmits<{
  'update:modelValue': [next: DraftSchemeExtras]
  applyScenario: [preset: DraftScenarioPreset]
  captureCamera: []
  previewCamera: [preset: DraftCameraPreset]
}>()

const customShellNode = ref('')

function patchExtras(patch: Partial<DraftSchemeExtras>): void {
  emit('update:modelValue', { ...props.modelValue, ...patch })
}

function patchXray(patch: Partial<DraftXrayConfig>): void {
  patchExtras({ xray: { ...props.modelValue.xray, ...patch } })
}

function toggleShellNode(name: string): void {
  const list = props.modelValue.xray.shellNodeNames
  const next = list.includes(name)
    ? list.filter((item) => item !== name)
    : [...list, name]
  patchXray({ shellNodeNames: next })
}

function addCustomShellNode(): void {
  const name = customShellNode.value.trim()
  if (name === '' || props.modelValue.xray.shellNodeNames.includes(name)) return
  patchXray({ shellNodeNames: [...props.modelValue.xray.shellNodeNames, name] })
  customShellNode.value = ''
}

function addScenarioFromSim(): void {
  const index = props.modelValue.scenarios.length + 1
  const used = new Set(props.modelValue.scenarios.map((s) => s.key))
  let key = `scenario_${index}`
  let n = index
  while (used.has(key)) {
    n += 1
    key = `scenario_${n}`
  }
  const next: DraftScenarioPreset = {
    key,
    label: `工况预设 ${index}`,
    color: '#00e5ff',
    description: '',
    presetValues: { ...props.simVars },
    autoMatch: false,
  }
  patchExtras({ scenarios: [...props.modelValue.scenarios, next] })
}

function updateScenario(
  key: string,
  patch: Partial<DraftScenarioPreset>,
): void {
  patchExtras({
    scenarios: props.modelValue.scenarios.map((item) =>
      item.key === key ? { ...item, ...patch } : item,
    ),
  })
}

function removeScenario(key: string): void {
  patchExtras({
    scenarios: props.modelValue.scenarios.filter((item) => item.key !== key),
  })
}

function updateCamera(key: string, label: string): void {
  patchExtras({
    cameraPresets: props.modelValue.cameraPresets.map((item) =>
      item.key === key ? { ...item, label } : item,
    ),
  })
}

function removeCamera(key: string): void {
  patchExtras({
    cameraPresets: props.modelValue.cameraPresets.filter(
      (item) => item.key !== key,
    ),
  })
}

function onColorInput(event: Event, apply: (hex: string) => void): void {
  if (event.target instanceof HTMLInputElement) apply(event.target.value)
}
</script>

<template>
  <section class="dt-extras-panel">
    <DtDisclosure
      title="大屏交互与视角（外壳透视 / 快捷工况 / 推荐视角）"
      :default-open="false"
    >
      <div class="flex flex-col gap-3">
        <div class="dt-extras-panel__block">
          <div class="flex items-center justify-between gap-2">
            <DtSwitch
              :model-value="modelValue.xray.enabled"
              label="启用外壳透视（X-Ray）"
              size="sm"
              @update:model-value="patchXray({ enabled: $event })"
            />
            <DtTag v-if="modelValue.xray.enabled" size="sm" intent="info">
              已选 {{ modelValue.xray.shellNodeNames.length }} 个外壳节点
            </DtTag>
          </div>
          <template v-if="modelValue.xray.enabled">
            <div v-if="nodeNames.length > 0" class="flex flex-wrap gap-1">
              <DtButton
                v-for="name in nodeNames.slice(0, 20)"
                :key="name"
                size="sm"
                variant="outline"
                :pressed="modelValue.xray.shellNodeNames.includes(name)"
                @click="toggleShellNode(name)"
              >
                {{ name }}
              </DtButton>
            </div>
            <div
              v-if="modelValue.xray.shellNodeNames.length > 0"
              class="flex flex-wrap gap-1"
            >
              <span
                v-for="picked in modelValue.xray.shellNodeNames"
                :key="picked"
                class="inline-flex items-center gap-0.5"
              >
                <DtTag size="sm" mono>{{ picked }}</DtTag>
                <DtIconButton
                  icon="close"
                  :label="`移除外壳节点 ${picked}`"
                  variant="ghost"
                  size="sm"
                  @click="toggleShellNode(picked)"
                />
              </span>
            </div>
            <div class="flex items-center gap-1.5">
              <DtInput
                v-model="customShellNode"
                class="min-w-0 flex-1"
                size="sm"
                placeholder="输入外壳节点名后回车添加"
                aria-label="新增外壳节点名"
                @enter="addCustomShellNode"
              />
              <DtButton size="sm" variant="soft" @click="addCustomShellNode">
                添加
              </DtButton>
            </div>
            <div class="grid grid-cols-2 gap-2">
              <DtNumberInput
                :model-value="modelValue.xray.shellOpacity"
                label="外壳不透明度"
                size="sm"
                :steppers="false"
                :range="{ min: 0.02, max: 1, step: 0.02 }"
                @update:model-value="
                  patchXray({ shellOpacity: $event ?? 0.16 })
                "
              />
              <fieldset class="dt-extras-panel__color-group">
                <legend class="dt-extras-panel__legend">线框高亮色</legend>
                <div class="flex items-center gap-1.5">
                  <input
                    class="dt-extras-panel__color"
                    type="color"
                    :value="modelValue.xray.wireframeColor"
                    aria-label="外壳透视线框颜色"
                    @input="
                      onColorInput($event, (hex) =>
                        patchXray({ wireframeColor: hex }),
                      )
                    "
                  />
                  <DtInput
                    class="min-w-0 flex-1"
                    size="sm"
                    :model-value="modelValue.xray.wireframeColor"
                    aria-label="外壳透视线框色值"
                    @update:model-value="patchXray({ wireframeColor: $event })"
                  />
                </div>
              </fieldset>
            </div>
          </template>
        </div>

        <div class="dt-extras-panel__block">
          <div class="flex items-center justify-between gap-2">
            <span class="text-xs font-medium text-text-secondary">
              快捷工况预设（{{ modelValue.scenarios.length }}）
            </span>
            <DtButton
              size="sm"
              variant="soft"
              icon="plus"
              @click="addScenarioFromSim"
            >
              存当前模拟值为工况
            </DtButton>
          </div>
          <div
            v-for="item in modelValue.scenarios"
            :key="item.key"
            class="flex items-center gap-1.5"
          >
            <input
              class="dt-extras-panel__color"
              type="color"
              :value="item.color"
              :aria-label="`${item.label}图例色`"
              @input="
                onColorInput($event, (hex) =>
                  updateScenario(item.key, { color: hex }),
                )
              "
            />
            <DtInput
              class="min-w-0 flex-1"
              size="sm"
              :model-value="item.label"
              aria-label="工况名称"
              @update:model-value="updateScenario(item.key, { label: $event })"
            />
            <DtIconButton
              icon="play"
              label="预览此工况"
              variant="ghost"
              size="sm"
              @click="emit('applyScenario', item)"
            />
            <DtIconButton
              icon="trash"
              label="删除工况预设"
              variant="ghost"
              intent="danger"
              size="sm"
              @click="removeScenario(item.key)"
            />
          </div>
        </div>

        <div class="dt-extras-panel__block">
          <div class="flex items-center justify-between gap-2">
            <span class="text-xs font-medium text-text-secondary">
              推荐观察视角（{{ modelValue.cameraPresets.length }}）
            </span>
            <DtButton
              size="sm"
              variant="soft"
              icon="focus"
              @click="emit('captureCamera')"
            >
              记录当前视角
            </DtButton>
          </div>
          <div
            v-for="cam in modelValue.cameraPresets"
            :key="cam.key"
            class="flex items-center gap-1.5"
          >
            <DtInput
              class="min-w-0 flex-1"
              size="sm"
              :model-value="cam.label"
              aria-label="视角名称"
              @update:model-value="updateCamera(cam.key, $event)"
            />
            <DtIconButton
              icon="focus"
              label="切换到此视角"
              variant="ghost"
              size="sm"
              @click="emit('previewCamera', cam)"
            />
            <DtIconButton
              icon="trash"
              label="删除推荐视角"
              variant="ghost"
              intent="danger"
              size="sm"
              @click="removeCamera(cam.key)"
            />
          </div>
        </div>
      </div>
    </DtDisclosure>
  </section>
</template>

<style scoped lang="scss">
.dt-extras-panel {
  padding: 10px 12px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--surface-sunken);
  --disclosure-pad-x: 4px;

  &__block {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding-top: 6px;
    border-top: 1px solid var(--border-subtle);

    &:first-child {
      padding-top: 0;
      border-top: 0;
    }
  }

  &__color-group {
    display: flex;
    flex-direction: column;
    gap: 4px;
    margin: 0;
    padding: 0;
    border: 0;
    min-width: 0;
  }

  &__legend {
    padding: 0;
    color: var(--text-secondary);
    font-size: var(--font-size-caption);
  }

  &__color {
    width: 28px;
    height: 28px;
    padding: 2px;
    border: 1px solid var(--border-default);
    border-radius: var(--radius-sm);
    background: var(--surface-base);
    cursor: pointer;
    flex-shrink: 0;
  }
}
</style>
