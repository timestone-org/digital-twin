<script setup lang="ts">
/**
 * @fileoverview 统一 3D 特效工作台弹窗：整合单插件试演与模型多槽位编排，消除嵌套弹窗与双 WebGL 上下文。
 */
import type { ModelEffect } from '@dt/contracts'
import type { ModelStructureSnapshot } from '@dt/three-core'
import {
  DtButton,
  DtIconButton,
  DtInput,
  DtModal,
  DtNotice,
  DtSegmented,
  DtSelect,
  DtSpinner,
} from '@dt/ui'
import { computed, defineAsyncComponent, ref } from 'vue'

import type { Asset } from '@/api/assets'
import {
  useEffectWorkspace,
  type WorkspaceStageHandle,
} from '../scripts/useEffectWorkspace'
import EffectConfigForm from './EffectConfigForm.vue'
import EffectPluginMetaPanel from './EffectPluginMetaPanel.vue'
import EffectPluginSimBar from './EffectPluginSimBar.vue'
import EffectWorkspacePinnedBar from './EffectWorkspacePinnedBar.vue'
import ModelEffectExtrasPanel from './ModelEffectExtrasPanel.vue'
import ModelEffectSlotsPanel from './ModelEffectSlotsPanel.vue'

const EffectWorkspaceStage = defineAsyncComponent({
  loader: () => import('./EffectWorkspaceStage.vue'),
  loadingComponent: DtSpinner,
})

const props = withDefaults(
  defineProps<{
    modelValue: boolean
    mode: 'single' | 'model'
    pluginId?: string | null | undefined
    asset?: Asset | null | undefined
    effect?: ModelEffect | null | undefined
    returnToModelId?: string | null | undefined
    canManagePlugins?: boolean | undefined
    canManageAssets?: boolean | undefined
    securityWarnings?: readonly string[] | undefined
  }>(),
  {
    pluginId: null,
    asset: null,
    effect: null,
    returnToModelId: null,
    canManagePlugins: false,
    canManageAssets: false,
    securityWarnings: () => [],
  },
)

const emit = defineEmits<{
  'update:modelValue': [open: boolean]
  changed: []
  saved: [effect: ModelEffect]
  coverUpdated: [pluginId: string, thumbnailUrl: string]
  openModel: [modelId: string]
  returnToModel: []
}>()

const stageRef = ref<WorkspaceStageHandle | null>(null)
const structure = ref<ModelStructureSnapshot>({
  nodeNames: [],
  materialNames: [],
})

const ws = useEffectWorkspace({
  mode: () => props.mode,
  modelValue: () => props.modelValue,
  pluginId: () => props.pluginId,
  asset: () => props.asset,
  effect: () => props.effect,
  canManagePlugins: () => props.canManagePlugins,
  canManageAssets: () => props.canManageAssets,
  securityWarnings: () => props.securityWarnings,
  getStage: () => stageRef.value,
  onClose: () => emit('update:modelValue', false),
  onChanged: () => emit('changed'),
  onSaved: (saved) => emit('saved', saved),
  onCoverUpdated: (pluginId, url) => emit('coverUpdated', pluginId, url),
  onOpenModel: (modelId) => emit('openModel', modelId),
  onReturnToModel: () => emit('returnToModel'),
})

const modalTitle = computed(() => {
  if (props.mode === 'single') {
    return ws.single.detail.value
      ? `${ws.single.detail.value.name} · 特效预览与配置台`
      : '特效配置台'
  }
  if (props.effect === null) {
    return `新建模型特效 · ${props.asset?.name ?? ''}`
  }
  return `配置模型特效 · ${props.effect.name}`
})

// 脏态统一由 ws.requestClose() 弹确认框，不再叠加 DtModal 的 :dirty 两次 Esc 守卫（BUG-314）
function onModalToggle(nextOpen: boolean): void {
  if (nextOpen) emit('update:modelValue', true)
  else void ws.requestClose()
}
</script>

<template>
  <DtModal
    :model-value="modelValue"
    :title="modalTitle"
    width="min(96vw, 90rem)"
    :close-on-backdrop="!ws.isDirty.value"
    @update:model-value="onModalToggle"
  >
    <div
      v-if="
        ws.loading.value &&
        (mode === 'model' || ws.single.detail.value === null)
      "
      class="flex items-center gap-2 py-8"
    >
      <DtSpinner />
      <span class="text-sm text-text-secondary">
        {{
          mode === 'single'
            ? '正在加载特效信息与预览舞台…'
            : '正在载入特效目录与模型特效…'
        }}
      </span>
    </div>

    <DtNotice
      v-else-if="
        ws.error.value !== '' &&
        mode === 'single' &&
        ws.single.detail.value === null
      "
      intent="danger"
      role="alert"
    >
      {{ ws.error.value }}
    </DtNotice>

    <div
      v-else-if="mode === 'model' || ws.single.detail.value !== null"
      class="dt-workspace-shell"
    >
      <div
        v-if="ws.visibleWarnings.value.length > 0"
        class="dt-workspace-warn"
        role="status"
      >
        <DtNotice intent="warning" icon="alert-triangle">
          <div class="flex flex-col gap-1">
            <strong>安全扫描提示：</strong>
            <ul class="m-0 list-disc pl-4 text-xs">
              <li
                v-for="(warn, idx) in ws.visibleWarnings.value"
                :key="warn + idx"
              >
                {{ warn }}
              </li>
            </ul>
          </div>
        </DtNotice>
        <DtIconButton
          icon="close"
          label="忽略安全提示"
          size="sm"
          variant="ghost"
          @click="ws.dismissWarnings()"
        />
      </div>

      <DtNotice v-if="ws.error.value !== ''" intent="danger" role="alert">
        {{ ws.error.value }}
      </DtNotice>

      <div
        v-if="mode === 'single' && ws.single.appliedModel.value !== null"
        class="dt-workspace-applied"
      >
        <DtNotice intent="success" icon="check">
          已将方案「{{
            ws.single.appliedModel.value.schemeName
          }}」应用到模型「{{ ws.single.appliedModel.value.name }}」
        </DtNotice>
        <DtButton
          size="sm"
          variant="soft"
          @click="ws.single.openAppliedModel()"
        >
          查看该模型特效
        </DtButton>
      </div>

      <div class="dt-workspace">
        <div class="dt-workspace__left">
          <div
            v-if="
              mode === 'single' && ws.single.versionOptions.value.length > 0
            "
            class="flex items-end gap-2"
          >
            <DtSelect
              :model-value="ws.single.selectedVersionStr.value"
              class="w-48"
              label="版本"
              :options="ws.single.versionOptions.value"
              size="sm"
              @update:model-value="ws.single.selectVersion($event)"
            />
          </div>

          <EffectWorkspaceStage
            ref="stageRef"
            :mode="mode"
            :spec="mode === 'single' ? ws.single.activeSpec.value : null"
            :preview-spec="
              mode === 'single'
                ? ws.single.activeVersion.value?.manifest.preview
                : undefined
            "
            :model-url="
              mode === 'single'
                ? ws.single.selectedModelUrl.value
                : ws.model.modelUrl.value
            "
            :config="mode === 'single' ? ws.single.configDraft.value : {}"
            :inline-definition="
              mode === 'model' ? ws.model.structuralDefinition.value : null
            "
            :variables="
              mode === 'single'
                ? ws.single.varDraft.value
                : ws.model.simVars.value
            "
            :coord-transform="
              mode === 'single'
                ? ws.single.coordTransform.value
                : ws.model.slotManager.coordTransform.value
            "
            :cover-plugin-id="
              mode === 'single' ? (ws.single.detail.value?.id ?? null) : null
            "
            :can-capture-cover="mode === 'single' && Boolean(canManagePlugins)"
            :auto-capture-cover="
              mode === 'single' &&
              Boolean(canManagePlugins) &&
              ws.single.detail.value?.thumbnailUrl === ''
            "
            @structure="structure = $event"
            @coord-transform="ws.updateCoordTransform($event)"
            @cover-updated="ws.handleCoverUpdated"
          />

          <div class="dt-workspace__sim">
            <EffectPluginSimBar
              v-if="mode === 'single'"
              v-model="ws.single.varDraft.value"
              :presets="ws.single.activeVersion.value?.manifest.presets"
              :variables="
                ws.single.activeVersion.value?.manifest.variables ?? []
              "
              @apply-preset="ws.single.applyPreset"
            />
            <EffectPluginSimBar
              v-else
              v-model="ws.model.simVars.value"
              :presets="ws.model.simPresets.value"
              :variables="
                ws.model.isLegacyV1.value
                  ? (effect?.manifest.variables ?? [])
                  : ws.model.slotManager.aggregatedVariables.value
              "
              @apply-preset="ws.model.applyScenarioPreset"
            />
          </div>
        </div>

        <div class="dt-workspace__right">
          <EffectWorkspacePinnedBar
            v-if="mode === 'single'"
            v-model:selected-model-id="ws.single.selectedModelId.value"
            v-model:scheme-name="ws.single.schemeName.value"
            mode="single"
            :model-options="ws.single.modelOptions.value"
            :can-manage-assets="Boolean(canManageAssets)"
            :can-save="ws.single.canSave.value"
            :is-draft-publishable="ws.single.isDraftPublishable.value"
            :saving="ws.saving.value"
            :return-to-model-id="returnToModelId"
            @save="ws.single.saveToModel()"
            @publish-and-save="ws.single.publishAndSave()"
            @return-to-model="ws.requestReturnToModel()"
          />
          <EffectWorkspacePinnedBar
            v-else
            v-model:scheme-name="ws.model.schemeName.value"
            mode="model"
            :model-options="ws.model.modelOptions.value"
            :selected-model-id="asset?.id ?? ''"
            :can-manage-assets="Boolean(canManageAssets)"
            :can-save="true"
            :saving="ws.saving.value"
            :return-to-model-id="returnToModelId"
            @save="ws.model.save()"
            @return-to-model="ws.requestReturnToModel()"
          />

          <DtSegmented
            v-if="mode === 'single'"
            v-model="ws.rightTab.value"
            class="shrink-0"
            :options="[
              { value: 'config', label: '参数配置', icon: 'settings-2' },
              { value: 'versions', label: '版本管理', icon: 'shield-check' },
              { value: 'info', label: '技术信息', icon: 'layers' },
            ]"
            size="sm"
            aria-label="特效配置面板"
          />

          <div class="dt-workspace__scroll">
            <template v-if="mode === 'single'">
              <template v-if="ws.rightTab.value === 'config'">
                <div class="mb-2 flex items-center justify-between gap-2">
                  <span class="text-xs text-text-secondary">
                    修改下方参数将实时更新左侧 3D 预览
                  </span>
                  <DtButton
                    size="sm"
                    variant="ghost"
                    @click="ws.single.resetToDefaults()"
                  >
                    恢复默认
                  </DtButton>
                </div>
                <EffectConfigForm
                  v-model="ws.single.configDraft.value"
                  :schema="ws.single.activeVersion.value?.manifest.configSchema"
                  :variables="ws.single.activeVersion.value?.manifest.variables"
                  :node-names="structure.nodeNames"
                  :material-names="structure.materialNames"
                />
              </template>
              <EffectPluginMetaPanel
                v-else-if="ws.single.detail.value !== null"
                :mode="ws.rightTab.value"
                :detail="ws.single.detail.value"
                :active-version="ws.single.activeVersion.value"
                :can-manage-plugins="Boolean(canManagePlugins)"
                :busy="ws.single.busy.value"
                @action="ws.single.runVersionAction"
                @select-version="ws.single.selectVersion"
              />
            </template>

            <template v-else>
              <div class="flex flex-col gap-2.5">
                <DtInput
                  v-model="ws.model.schemeDesc.value"
                  label="方案说明（可选）"
                  size="sm"
                  placeholder="简述适用设备与联动效果"
                />
                <DtNotice v-if="ws.model.isLegacyV1.value" intent="info">
                  该方案为早期声明式 v1
                  特效配置（完全兼容现有大屏）。可在左侧拖动模拟滑块验证效果、修改名称说明，或返回列表通过「替换」更新
                  JSON 文件。
                </DtNotice>
                <template v-else>
                  <ModelEffectSlotsPanel
                    v-model:add-plugin-slug="
                      ws.model.slotManager.addPluginSlug.value
                    "
                    v-model:active-slot-key="
                      ws.model.slotManager.activeSlotKey.value
                    "
                    v-model:coord-transform="
                      ws.model.slotManager.coordTransform.value
                    "
                    :slots="ws.model.slotManager.slots.value"
                    :add-plugin-options="
                      ws.model.slotManager.addPluginOptions.value
                    "
                    :undo-slot="
                      ws.model.slotManager.undoEntry.value?.slot ?? null
                    "
                    :show-coord-controls="false"
                    @add="ws.model.slotManager.addSelectedPlugin()"
                    @remove="ws.model.slotManager.removeSlot($event)"
                    @toggle="ws.model.slotManager.toggleSlotEnabled"
                    @rename="ws.model.slotManager.renameSlot"
                    @reorder="ws.model.slotManager.reorderSlot"
                    @undo-remove="ws.model.slotManager.undoRemoveSlot()"
                    @dismiss-undo="ws.model.slotManager.clearUndo()"
                  />
                  <EffectConfigForm
                    v-if="
                      ws.model.slotManager.activeSlot.value !== null &&
                      ws.model.slotManager.activeManifest.value !== undefined
                    "
                    :model-value="ws.model.slotManager.activeSlot.value.config"
                    :schema="
                      ws.model.slotManager.activeManifest.value.configSchema
                    "
                    :variables="
                      ws.model.slotManager.activeManifest.value.variables
                    "
                    :node-names="structure.nodeNames"
                    :material-names="structure.materialNames"
                    @update:model-value="
                      ws.model.slotManager.updateActiveSlotConfig($event)
                    "
                  />
                  <ModelEffectExtrasPanel
                    :model-value="ws.model.extras.value"
                    :node-names="structure.nodeNames"
                    :sim-vars="ws.model.simVars.value"
                    @update:model-value="ws.model.updateExtras($event)"
                    @apply-scenario="ws.model.applyScenarioPreset($event)"
                    @capture-camera="ws.model.captureCameraPreset()"
                    @preview-camera="ws.model.previewCameraPreset($event)"
                  />
                </template>
              </div>
            </template>
          </div>
        </div>
      </div>
    </div>

    <template #footer>
      <DtIconButton
        v-if="
          mode === 'single' &&
          canManagePlugins &&
          ws.single.detail.value !== null &&
          ws.single.detail.value.source !== 'builtin'
        "
        class="mr-auto"
        variant="ghost"
        intent="danger"
        icon="trash"
        label="删除该特效"
        :disabled="ws.single.busy.value"
        @click="ws.single.removeWholePlugin()"
      />
      <DtButton variant="outline" intent="neutral" @click="ws.requestClose()">
        {{ mode === 'single' ? '关闭' : '取消' }}
      </DtButton>
    </template>
  </DtModal>
</template>

<style scoped lang="scss">
.dt-workspace-shell {
  display: flex;
  flex-direction: column;
  gap: 10px;
  height: min(calc(100vh - 13.75rem), 48rem);
  max-height: min(calc(100vh - 13.75rem), 48rem);
  min-height: 0;
  overflow: hidden;

  @media (width < 1024px) {
    height: auto;
    max-height: none;
    overflow: visible;
  }
}

.dt-workspace-warn,
.dt-workspace-applied {
  display: flex;
  flex-shrink: 0;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 10px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--surface-sunken);
}

.dt-workspace {
  display: grid;
  grid-template-columns: minmax(0, 1.35fr) minmax(22rem, 1fr);
  gap: 16px;
  flex: 1;
  min-height: 0;
  overflow: hidden;

  &__left {
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
  }

  &__sim {
    flex-shrink: 0;
    max-height: min(26vh, 13rem);
    overflow-y: auto;
  }

  &__right {
    display: flex;
    flex-direction: column;
    gap: 10px;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
  }

  &__scroll {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding-right: 4px;
  }

  @media (width < 1024px) {
    grid-template-columns: minmax(0, 1fr);
    flex: none;
    overflow: visible;

    &__left,
    &__sim,
    &__right,
    &__scroll {
      max-height: none;
      overflow: visible;
    }
  }
}
</style>
