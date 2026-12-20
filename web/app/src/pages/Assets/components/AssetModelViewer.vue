<script setup lang="ts">
/** @fileoverview 三维模型预览器，用于展示模型并支持叠加预览模型特效与交互操作。 */
import {
  ModelEffectHost,
  WEBGL_UNAVAILABLE_MESSAGE,
  createSceneCore,
  createWebGLRenderer,
  disposeScene,
  disposeSceneGraph,
  frameObject,
  inspectModelStructure,
  loadTwinModel,
  useRenderLoop,
  type ModelEffectPackage,
  type ModelStructureSnapshot,
  type SceneCore,
  type TwinModelAsset,
} from '@dt/three-core'
import { DEFAULT_MODEL_EFFECT } from '@dt/twin-config'
import { DtButton, DtNotice, DtProgress, DtSpinner, DtTag } from '@dt/ui'
import { onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'

/** 已加载三维模型的根节点类型。 */
type ModelRoot = TwinModelAsset['root']

const props = defineProps<{
  /** 模型原件地址。 */
  url: string
  /** 可选的特效包地址。 */
  effectUrl?: string
  /** 可选的内联特效定义，用于实时预览。 */
  inlineDefinition?: Record<string, unknown> | null
  /** 可选的实时变量模拟值映射。 */
  simulationVars?: Readonly<Record<string, number>>
}>()

const emit = defineEmits<{
  structure: [snapshot: ModelStructureSnapshot]
}>()

const host = ref<HTMLElement | null>(null)
const core = shallowRef<SceneCore | null>(null)
const model = shallowRef<ModelRoot | null>(null)
const effectPkg = shallowRef<ModelEffectPackage | null>(null)
const previewTheme = ref('')
const previewXray = ref(false)

const error = ref('')
const isCorrupt = ref(false)
const isLoading = ref(true)
const ratio = ref(0)
const hasLength = ref(false)

const effectHost = new ModelEffectHost((loaded) => {
  effectPkg.value = loaded
  previewTheme.value = loaded?.themes[0]?.key ?? ''
  previewXray.value = false
})

const loop = useRenderLoop({
  core: () => core.value,
  element: () => host.value,
  onFrame: (deltaS) => {
    if (deltaS > 0) effectHost.update(deltaS)
  },
})

let loading: AbortController | null = null
let inlineTimer: ReturnType<typeof setTimeout> | null = null

/** 组装当前特效预览的配置与覆盖参数。 */
function buildEffectArgs(): {
  config: typeof DEFAULT_MODEL_EFFECT
  overrides: {
    theme?: string
    xray: boolean
    varOverrides?: Readonly<Record<string, number>>
  }
} {
  const hasSim =
    props.simulationVars !== undefined &&
    Object.keys(props.simulationVars).length > 0
  return {
    config: {
      ...DEFAULT_MODEL_EFFECT,
      enabled: true,
      theme: previewTheme.value,
      xray: previewXray.value,
    },
    overrides: {
      ...(previewTheme.value !== '' ? { theme: previewTheme.value } : {}),
      xray: previewXray.value,
      ...(hasSim && props.simulationVars !== undefined
        ? { varOverrides: props.simulationVars }
        : {}),
    },
  }
}

/** 根据当前预览模式同步模型特效。 */
function syncEffect(): void {
  if (props.inlineDefinition !== undefined) {
    if (props.inlineDefinition === null || model.value === null) {
      effectHost.clear()
      return
    }
    const { config, overrides } = buildEffectArgs()
    void effectHost.loadFromDefinition(
      model.value,
      props.inlineDefinition,
      config,
      overrides,
    )
    return
  }
  const url = props.effectUrl?.trim() ?? ''
  const { config, overrides } = buildEffectArgs()
  effectHost.loadFromUrl(
    model.value,
    url,
    { ...config, enabled: url !== '' },
    overrides,
  )
}

/**
 * 切换特效预览主题。
 * @param key 主题标识
 */
function pickTheme(key: string): void {
  previewTheme.value = key
  syncEffect()
}

/** 切换外壳透视预览状态。 */
function toggleXray(): void {
  previewXray.value = !previewXray.value
  syncEffect()
}

/** 清除当前模型及其特效资源。 */
function releaseModel(): void {
  effectHost.clear()
  const current = model.value
  if (current === null) return
  current.removeFromParent()
  disposeSceneGraph(current)
  model.value = null
}

/** 加载并展示当前地址的三维模型。 */
async function load(): Promise<void> {
  const scene = core.value
  if (scene === null) return
  const controller = new AbortController()
  loading = controller
  isLoading.value = true
  error.value = ''
  isCorrupt.value = false
  try {
    const asset = await loadTwinModel(props.url, {
      signal: controller.signal,
      onProgress: (loaded, total) => {
        hasLength.value = total > 0
        ratio.value = total > 0 ? loaded / total : 0
      },
    })
    releaseModel()
    model.value = asset.root
    scene.modelRoot.add(asset.root)
    frameObject(scene, asset.root)
    emit('structure', inspectModelStructure(asset.root))
    syncEffect()
  } catch (caught) {
    if (!controller.signal.aborted) {
      isCorrupt.value =
        caught instanceof RangeError || caught instanceof SyntaxError
      error.value = isCorrupt.value
        ? '模型文件无法解析（可能已损坏），请重新上传原件'
        : caught instanceof Error
          ? caught.message
          : '模型加载失败'
    }
  } finally {
    if (loading === controller) {
      loading = null
      isLoading.value = false
    }
  }
}

watch(() => props.effectUrl, syncEffect)
watch(
  () => props.inlineDefinition,
  () => {
    if (inlineTimer !== null) clearTimeout(inlineTimer)
    inlineTimer = setTimeout(() => {
      inlineTimer = null
      syncEffect()
    }, 80)
  },
  { deep: true },
)
watch(
  () => props.simulationVars,
  (next) => {
    if (next === undefined) return
    effectHost.setValues(undefined, {
      ...(previewTheme.value !== '' ? { theme: previewTheme.value } : {}),
      xray: previewXray.value,
      varOverrides: next,
    })
  },
  { deep: true },
)

onMounted(() => {
  const container = host.value
  if (container === null) return
  const renderer = createWebGLRenderer()
  if (renderer === null) {
    error.value = WEBGL_UNAVAILABLE_MESSAGE
    isLoading.value = false
    return
  }
  core.value = createSceneCore({ container, renderer })
  loop.start()
  void load()
})

onBeforeUnmount(() => {
  if (inlineTimer !== null) clearTimeout(inlineTimer)
  loading?.abort()
  loading = null
  effectHost.dispose()
  releaseModel()
  const scene = core.value
  if (scene !== null) disposeScene(scene)
  core.value = null
})
</script>

<template>
  <div class="dt-model-viewer">
    <div ref="host" class="dt-model-viewer__stage" />

    <div
      v-if="
        effectPkg !== null &&
        (effectPkg.themes.length > 0 || effectPkg.xray !== null) &&
        !isLoading &&
        error === ''
      "
      class="dt-model-viewer__vfxbar"
    >
      <DtButton
        v-for="theme in effectPkg.themes"
        :key="theme.key"
        size="sm"
        variant="ghost"
        :pressed="previewTheme === theme.key"
        @click="pickTheme(theme.key)"
      >
        <span
          class="dt-model-viewer__swatch"
          aria-hidden="true"
          :style="{ background: theme.swatch }"
        />
        {{ theme.label }}
      </DtButton>
      <DtButton
        v-if="effectPkg.xray !== null"
        size="sm"
        variant="ghost"
        icon="scan-eye"
        :pressed="previewXray"
        @click="toggleXray"
      >
        外壳透视
      </DtButton>
    </div>

    <div v-if="isLoading" class="dt-model-viewer__veil">
      <DtSpinner />
      <DtProgress
        v-if="hasLength"
        class="dt-model-viewer__bar"
        :value="ratio * 100"
      />
      <p class="dt-model-viewer__hint">正在下载模型…</p>
    </div>

    <div v-else-if="error !== ''" class="dt-model-viewer__veil">
      <DtNotice intent="danger">{{ error }}</DtNotice>
      <DtButton v-if="!isCorrupt" size="sm" variant="outline" @click="load()">
        重试
      </DtButton>
    </div>

    <DtTag v-else class="dt-model-viewer__tip" size="sm">
      拖动旋转 · 滚轮缩放 · 右键平移
    </DtTag>
  </div>
</template>

<style scoped lang="scss">
.dt-model-viewer {
  position: relative;
  display: flex;
  overflow: hidden;
  min-height: 16rem;
  flex: 1;
  border-radius: var(--radius-sm);
  background: var(--surface-sunken);

  &__stage {
    position: relative;
    flex: 1;
  }

  &__vfxbar {
    position: absolute;
    top: 8px;
    left: 8px;
    z-index: 2;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px;
    padding: 4px;
    border: 1px solid var(--border-default);
    border-radius: var(--radius-md);
    background: var(--surface-overlay);
    backdrop-filter: blur(8px);
  }

  &__swatch {
    display: inline-block;
    width: 9px;
    height: 9px;
    border-radius: 50%;
    border: 1px solid var(--border-strong);
  }

  &__veil {
    position: absolute;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    padding: 16px;
    gap: 12px;
    inset: 0;
  }

  &__bar {
    width: min(20rem, 70%);
  }

  &__hint {
    margin: 0;
    color: var(--text-secondary);
    font-size: var(--ctl-hint-fs-md);
  }

  &__tip {
    position: absolute;
    right: 8px;
    bottom: 8px;
    pointer-events: none;
  }
}
</style>
