<script setup lang="ts">
/**
 * @fileoverview 模型检查器：模型素材、摆放、外观、内置动画与场景特效。
 *
 * ⚠ 落库的是素材引用 `asset:<uuid>` 不是 URL：URL 换一次部署就 404，而配置里
 * 存的那一份没有任何一处会报错，表现只是这张屏上的模型不见了。
 * ⚠ 收整份 `TwinModelRef`、回整份：就地改 props 的那次界面照常刷新，
 * 但上层按引用比对时会当成「没变」，撤销栈里前后两帧指向同一个对象。
 * ⚠ 不给配「保留原始材质」：本项目从不做统一提亮，一律用 GLB 自带的 PBR，
 * 那个开关关掉也没有另一档行为。字段本身留着，存量数据照常读得出来。
 */
import {
  parseAssetRef,
  type BindingPayload,
  type ModelEffect,
} from '@dt/contracts'
import type { ModelAnimationEntry } from '@dt/three-core'
import type { TwinCamera, TwinModelRef, Vec3 } from '@dt/twin-config'
import { DEFAULT_MODEL_EFFECT, TWIN_COORD_FRAMES } from '@dt/twin-config'
import {
  DtButton,
  DtColorInput,
  DtField,
  DtIcon,
  DtNotice,
  DtNumberInput,
  DtSegmented,
  DtSwitch,
  DtIconButton,
} from '@dt/ui'
import { computed, onUnmounted, ref, watch } from 'vue'
import { listModelEffects } from '@/api/assets'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { useAssetName } from '@/features/assets/useAssetName'

import AssetPickerDialog from '@/components/assets/AssetPickerDialog.vue'

import ModelVariantPicker from './ModelVariantPicker.vue'

import { syncEffectVariableControls } from '../../scripts/effectHelpers'
import { useTwinEffectSimulation } from '../../scripts/effectSimulation'
import {
  SCENE_LOOKS,
  applySceneLook,
  matchesSceneLook,
} from '../../scripts/sceneLooks'
import { COORD_FRAME_OPTIONS, coordText } from '../../scripts/coordFrame'

import InspectorSection from '../fields/InspectorSection.vue'
import InspectorTabs from '../fields/InspectorTabs.vue'
import ModelEffectFields from '../fields/ModelEffectFields.vue'
import NodePicker from '../fields/NodePicker.vue'
import SceneEffectsFields from '../fields/SceneEffectsFields.vue'
import Vec3Field from '../fields/Vec3Field.vue'

const props = defineProps<{
  modelValue: TwinModelRef
  animationClips?: readonly ModelAnimationEntry[] | undefined
  /**
   * 当前基准的原点（世界坐标），视口算出来的。
   * ⚠ 不在这里自己算：`center` 那一档要模型的世界包围盒，只有视口手上有。
   */
  frameOrigin: Vec3
  cameras?: readonly TwinCamera[]
  bindings?: readonly BindingPayload[]
  isDirty?: boolean
}>()

const emit = defineEmits<{
  'update:modelValue': [TwinModelRef]
  pickPoint: [fieldKey: string]
  dropBinding: [fieldKey: string]
  importCameras: [cameras: TwinCamera[]]
}>()

/** 与归一化的钳制一致；越界值会被存回时静默改写，界面上先拦住。 */
const SCALE_RANGE = { min: 0.001, max: 1000, step: 0.1 } as const
const ROTATION_STEP = 5
/** 动画速度：0 表示暂停，负值表示反向播放。 */
const SPEED_RANGE = { min: -4, max: 4, step: 0.05 } as const

const tab = ref('model')
const previousBackground = ref('#05080f')
const simulation = useTwinEffectSimulation()
const availableEffects = ref<ModelEffect[]>([])
const dismissedEffectPrompt = ref(false)
const effectsFetch = useRacedFetch()

const tabs = computed(
  () =>
    [
      { value: 'model', label: '模型' },
      { value: 'scene', label: '场景' },
      { value: 'animation', label: '动画' },
      {
        value: 'effect',
        label:
          availableEffects.value.length > 0
            ? `特效(${availableEffects.value.length})`
            : '特效',
      },
    ] as const,
)

const assetId = computed(() => parseAssetRef(props.modelValue.asset))
const activeEffectHasHoloFloor = computed(() => {
  if (!props.modelValue.effect.enabled) return false
  const found = availableEffects.value.find(
    (item) => item.id === props.modelValue.effect.effectId,
  )
  return (
    found?.manifest.layers.some((layer) => layer.kind === 'holoFloor') ?? false
  )
})
const showQuickEnableEffect = computed(
  () =>
    !dismissedEffectPrompt.value &&
    assetId.value !== null &&
    !props.modelValue.effect.enabled &&
    availableEffects.value.length > 0,
)

async function refreshAvailableEffects(id: string | null): Promise<void> {
  effectsFetch.cancel()
  if (id === null) {
    availableEffects.value = []
    return
  }
  await effectsFetch.run((signal) => listModelEffects(id, signal), {
    ok: (list) => {
      availableEffects.value = list
    },
    fail: () => {
      availableEffects.value = []
    },
    settled: () => undefined,
  })
}

watch(
  assetId,
  (id) => {
    dismissedEffectPrompt.value = false
    void refreshAvailableEffects(id)
  },
  { immediate: true },
)
onUnmounted(() => effectsFetch.cancel())

function quickEnableFirstEffect(): void {
  const first = availableEffects.value[0]
  if (first === undefined) return
  write({
    effect: {
      ...props.modelValue.effect,
      enabled: true,
      effectId: first.id,
      theme: first.manifest.themes[0]?.key ?? '',
      variables: syncEffectVariableControls(
        first.manifest.variables,
        props.modelValue.effect.variables,
      ),
    },
  })
  tab.value = 'effect'
}

function disableStagePedestal(): void {
  write({
    sceneEffects: {
      ...props.modelValue.sceneEffects,
      pedestal: { ...props.modelValue.sceneEffects.pedestal, enabled: false },
    },
  })
}

const clipNames = computed(() =>
  (props.animationClips ?? [])
    .filter((clip) => !clip.ambiguous)
    .map((clip) => clip.name),
)
const pickerOpen = ref(false)
const assetLabel = useAssetName(() => props.modelValue.asset)

function write(patch: Partial<TwinModelRef>): void {
  emit('update:modelValue', { ...props.modelValue, ...patch })
}

function emptyModelEffect(): TwinModelRef['effect'] {
  return { ...DEFAULT_MODEL_EFFECT, layerOverrides: {}, variables: [] }
}

function onPick(assetRef: string): void {
  if (assetRef === props.modelValue.asset) return
  simulation?.clear()
  write({ asset: assetRef, effect: emptyModelEffect() })
}

function clearAsset(): void {
  simulation?.clear()
  write({ asset: '', effect: emptyModelEffect() })
}

/** 缩放没有「空」这一档：清空输入框时回到 1。 */
function writeScale(next: number | undefined): void {
  write({ scale: next ?? 1 })
}

function writeSpeed(next: number | undefined): void {
  write({ animations: { ...props.modelValue.animations, speed: next ?? 1 } })
}

function writeClips(clips: string[]): void {
  write({ animations: { ...props.modelValue.animations, clips } })
}

function writeAnimationsEnabled(enabled: boolean): void {
  write({ animations: { ...props.modelValue.animations, enabled } })
}

function writeRotation(rotation: Vec3): void {
  write({ rotation })
}

/** 分段控件给回来的是裸字符串；对不上闭合联合就当没切。 */
function writeCoordFrame(value: string): void {
  const found = TWIN_COORD_FRAMES.find((item) => item === value)
  if (found !== undefined) write({ coordFrame: found })
}

const originText = computed(() => coordText(props.frameOrigin))

/** 背景空串 = 透明；关掉开关就是把它清成空串，不是配一个黑。 */
function toggleBackground(opaque: boolean): void {
  if (!opaque) previousBackground.value = props.modelValue.background
  write({ background: opaque ? previousBackground.value : '' })
}
</script>

<template>
  <div class="model-inspector">
    <InspectorTabs v-model="tab" :options="tabs" label="模型属性分组" />
    <template v-if="tab === 'model'">
      <InspectorSection title="模型素材">
        <div
          class="flex min-w-0 items-center gap-2 rounded-sm border border-border-subtle px-2 py-1.5"
        >
          <DtIcon
            name="layers"
            :size="14"
            class="shrink-0 text-text-secondary"
          />
          <span
            class="min-w-0 flex-1 truncate text-xs text-text-primary"
            :title="assetLabel"
          >
            {{ assetLabel }}
          </span>
        </div>
        <div class="flex items-center gap-1.5">
          <DtButton
            variant="soft"
            class="flex-1"
            size="sm"
            icon="folder-open"
            @click="pickerOpen = true"
          >
            选择模型
          </DtButton>
          <DtIconButton
            variant="ghost"
            size="sm"
            :disabled="modelValue.asset === ''"
            intent="neutral"
            icon="close"
            label="清除"
            @click="clearAsset"
          />
        </div>
        <ModelVariantPicker
          :asset-ref="modelValue.asset"
          :model-value="modelValue.variant"
          @update:model-value="write({ variant: $event })"
        />
        <DtNotice
          v-if="showQuickEnableEffect"
          intent="info"
          data-test="quick-enable-model-effect"
        >
          检测到该模型已配置 {{ availableEffects.length }} 套预设特效。
          <div class="mt-1 flex flex-wrap gap-1.5">
            <DtButton
              size="sm"
              variant="soft"
              icon="sparkles"
              @click="quickEnableFirstEffect"
            >
              一键启用
            </DtButton>
            <DtButton
              size="sm"
              variant="ghost"
              @click="dismissedEffectPrompt = true"
            >
              暂不启用
            </DtButton>
          </div>
        </DtNotice>
      </InspectorSection>

      <InspectorSection title="模型变换">
        <DtNumberInput
          :model-value="modelValue.scale"
          :range="SCALE_RANGE"
          :steppers="false"
          label="缩放"
          size="sm"
          @update:model-value="writeScale"
        />
        <fieldset class="model-inspector__vec-group">
          <!-- 模型自己的位置恒是世界坐标：基准是由它定出来的，跟着基准换算会绕回自身 -->
          <legend class="model-inspector__vec-legend">位置（世界坐标）</legend>
          <Vec3Field
            :model-value="modelValue.position"
            @update:model-value="write({ position: $event })"
          />
        </fieldset>
        <fieldset class="model-inspector__vec-group">
          <legend class="model-inspector__vec-legend">旋转（度）</legend>
          <Vec3Field
            :model-value="modelValue.rotation"
            :step="ROTATION_STEP"
            @update:model-value="writeRotation"
          />
        </fieldset>
      </InspectorSection>

      <InspectorSection title="坐标基准">
        <DtField
          label="坐标原点"
          hint="仅切换坐标显示基准，不改变场景对象的位置"
          size="sm"
        >
          <DtSegmented
            :model-value="modelValue.coordFrame"
            :options="COORD_FRAME_OPTIONS"
            size="sm"
            block
            aria-label="坐标基准"
            @update:model-value="writeCoordFrame"
          />
        </DtField>
        <p class="text-xs text-text-disabled">
          「模型中心」以模型包围盒的水平中心为原点，保留原高度。
        </p>
        <p class="text-xs text-text-disabled">
          当前原点（世界坐标）：{{ originText }}
        </p>
      </InspectorSection>
    </template>

    <template v-else-if="tab === 'scene'">
      <InspectorSection title="场景风格">
        <div role="group" aria-label="场景风格" class="model-inspector__looks">
          <DtButton
            v-for="look in SCENE_LOOKS"
            :key="look.id"
            size="sm"
            class="model-inspector__look"
            :title="look.hint"
            :pressed="matchesSceneLook(modelValue, look)"
            @click="emit('update:modelValue', applySceneLook(modelValue, look))"
          >
            <span
              class="model-inspector__sample"
              aria-hidden="true"
              :class="`model-inspector__sample--${look.id}`"
              :style="{
                '--sample-bg': look.background || undefined,
                '--sample-color': look.pedestal.color,
              }"
            />
            {{ look.label }}
          </DtButton>
        </div>
        <p class="text-xs text-text-secondary">
          选择风格后，可继续调整背景、星空、底座和光柱。
        </p>
      </InspectorSection>
      <InspectorSection title="背景与参考网格">
        <DtSwitch
          :model-value="modelValue.background !== ''"
          label="不透明背景"
          size="sm"
          @update:model-value="toggleBackground"
        />
        <DtColorInput
          v-if="modelValue.background !== ''"
          :model-value="modelValue.background"
          label="背景色"
          size="sm"
          @update:model-value="write({ background: $event })"
        />
        <p v-else class="text-xs text-text-disabled">
          透明背景下可显示底层大屏内容。
        </p>
        <DtSwitch
          :model-value="modelValue.showGroundGrid"
          label="地面网格"
          size="sm"
          @update:model-value="write({ showGroundGrid: $event })"
        />
        <p class="text-xs text-text-disabled">
          同时控制大屏和编辑视口中的参考网格与坐标轴。
        </p>
      </InspectorSection>

      <InspectorSection title="舞台环境">
        <DtNotice
          v-if="
            modelValue.sceneEffects.pedestal.enabled && activeEffectHasHoloFloor
          "
          intent="warning"
          data-test="stage-pedestal-conflict"
        >
          当前启用的模型特效自带全息底座，可能与舞台底座重叠。
          <DtButton
            class="mt-1"
            size="sm"
            variant="soft"
            @click="disableStagePedestal"
          >
            关闭舞台底座避让
          </DtButton>
        </DtNotice>
      </InspectorSection>
      <SceneEffectsFields
        :model-value="modelValue.sceneEffects"
        @update:model-value="write({ sceneEffects: $event })"
      />
    </template>
    <template v-else-if="tab === 'animation'">
      <InspectorSection title="模型旋转">
        <DtSwitch
          :model-value="modelValue.autoRotate"
          label="自动旋转"
          size="sm"
          @update:model-value="write({ autoRotate: $event })"
        />
      </InspectorSection>
      <InspectorSection title="动画默认行为">
        <p class="text-xs text-text-disabled">
          单个动画的点位控制和试播请在左侧「模型动画」中配置；这里仅影响未单独配置的动画。
        </p>
        <DtSwitch
          :model-value="modelValue.animations.enabled"
          label="默认播放未单独配置的动画"
          size="sm"
          @update:model-value="writeAnimationsEnabled"
        />
        <template v-if="modelValue.animations.enabled">
          <span class="text-xs text-text-secondary">播放动画片段</span>
          <NodePicker
            :model-value="modelValue.animations.clips"
            :candidates="clipNames"
            item-name="动画片段"
            placeholder="动画片段名称"
            empty-hint="填写 GLB 模型中定义的动画片段名称。"
            @update:model-value="writeClips"
          />
          <p class="text-xs text-text-disabled">
            留空时播放全部片段；填写后仅播放指定片段。
          </p>
          <DtNumberInput
            :model-value="modelValue.animations.speed"
            :range="SPEED_RANGE"
            :steppers="false"
            label="速度倍率"
            hint="0 表示暂停，负值表示反向播放"
            size="sm"
            @update:model-value="writeSpeed"
          />
        </template>
      </InspectorSection>
    </template>
    <ModelEffectFields
      v-else
      :model="modelValue"
      :cameras="cameras ?? []"
      :bindings="bindings ?? []"
      :is-dirty="isDirty === true"
      @update:effect="write({ effect: $event })"
      @pick-point="emit('pickPoint', $event)"
      @drop-binding="emit('dropBinding', $event)"
      @import-cameras="emit('importCameras', $event)"
      @disable-pedestal="disableStagePedestal"
    />

    <AssetPickerDialog
      v-model="pickerOpen"
      kind="model"
      title="选择三维模型"
      :current="modelValue.asset === '' ? undefined : modelValue.asset"
      @pick="onPick"
    />
  </div>
</template>

<style scoped lang="scss">
.model-inspector {
  min-width: 0;

  &__vec-group {
    display: flex;
    flex-direction: column;
    gap: 0.375rem;
    margin: 0;
    padding: 0;
    border: 0;
    min-width: 0;
  }

  &__vec-legend {
    padding: 0;
    color: var(--text-secondary);
    font-size: var(--font-size-caption);
  }
  &__looks {
    display: grid;
    gap: 0.375rem;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 4.5rem), 1fr));
  }
  &__look.dt-btn {
    height: auto;
    min-width: 0;
    padding: 0.35rem 0.25rem 0.5rem;
    border: 1px solid var(--border-subtle);
    &[aria-pressed='true'] {
      border-color: var(--border-focus);
    }
    :deep(.dt-btn__label) {
      width: 100%;
    }
  }
  &__sample {
    position: relative;
    display: block;
    height: 1.65rem;
    margin-bottom: 0.4rem;
    overflow: hidden;
    border-radius: var(--radius-sm);
    background:
      radial-gradient(
        ellipse at 50% 85%,
        color-mix(in srgb, var(--sample-color) 40%, transparent),
        transparent 72%
      ),
      var(--sample-bg);
    &::after {
      position: absolute;
      content: '';
      inset: 45% 18% 12%;
      border: 1px solid var(--sample-color);
      border-radius: 50%;
      box-shadow: 0 0 5px
        color-mix(in srgb, var(--sample-color) 50%, transparent);
    }
    &--aurora::before {
      position: absolute;
      content: '';
      inset: 15% 24% 25%;
      border: 1px solid var(--sample-color);
      border-radius: 50% 50% 28% 28% / 100% 100% 30% 30%;
    }
    &--overlay {
      background: repeating-conic-gradient(
          var(--border-default) 0 25%,
          var(--surface-sunken) 0 50%
        )
        0 0 / 10px 10px;
      &::after {
        display: none;
      }
    }
  }
}
</style>
