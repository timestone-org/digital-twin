<script setup lang="ts">
/**
 * @fileoverview 仪表盘单个模块节点的渲染宿主，负责加载模块、求值绑定数据、
 * 隔离加载与渲染失败边界，并转发交互联动事件与卡片外观配置。
 */
import type { BindingView, CardChrome, InteractionEvent } from '@dt/contracts'
import {
  computed,
  h,
  defineAsyncComponent,
  inject,
  onBeforeUnmount,
  onErrorCaptured,
  ref,
  shallowRef,
  watch,
  watchEffect,
  type Component,
} from 'vue'

import { provideOverlayChrome } from '@dt/ui'
import { cardVars, resolveCardChrome } from './cardVars'
import { INTERACTION_KEY } from './interactionRuntime'
import ModuleFallback from './ModuleFallback.vue'
import ModuleStatusOverlay from './ModuleStatusOverlay.vue'
import { resolveModuleConfig, type GetModuleManifest } from './nodeTree'
import { useRuntimeData } from './runtimeData'
import { useModuleEvaluation } from './useModuleEvaluation'
import { useSeriesSlots } from './useSeriesSlots'

const props = defineProps<{
  moduleType: string
  /** 节点配置。 */
  config?: Record<string, unknown>
  bindings?: readonly BindingView[]
  /** 画布节点标识。 */
  nodeId?: string
  /** 大屏级默认卡片外观。 */
  cardChrome?: CardChrome | undefined
  /** 按模块类型获取模块清单的解析器。 */
  getManifest: GetModuleManifest
}>()

const LOAD_ATTEMPT_LIMIT = 1 // 异步加载最大重试次数

const LOAD_TIMEOUT_MS = 15_000 // 异步加载超时毫秒数

const loadingTitle = inject<((type: string) => string) | null>(
  'dt.moduleLoading',
  null,
)
const runtimeData = useRuntimeData()

const manifest = computed(() => props.getManifest(props.moduleType))

const renderFailure = ref<string | null>(null)
const loadFailure = ref<string | null>(null)
const asyncComponent = shallowRef<Component | null>(null)
let loadGeneration = 0

onBeforeUnmount(() => {
  loadGeneration += 1
})

/**
 * 将未知错误对象转换为可读的错误提示文本。
 * @param error 捕获到的错误值
 */
function describeError(error: unknown): string {
  if (error instanceof Error) return error.message
  return typeof error === 'string' ? error : '未知错误'
}

onErrorCaptured((error) => {
  renderFailure.value = describeError(error)
  return false
})

/**
 * 将模块加载器包装为带超时与重试边界的异步组件。
 * @param loader 返回模块默认导出的异步加载函数
 * @param generation 当前加载批次标识
 */
function toAsyncComponent(
  loader: () => Promise<{ default: Component }>,
  generation: number,
): Component {
  return defineAsyncComponent({
    loader: async () => (await loader()).default,
    ...(loadingTitle?.(props.moduleType)
      ? {
          delay: 0,
          loadingComponent: () =>
            h(
              'div',
              { role: 'status', class: 'dt-scene-progress' },
              loadingTitle(props.moduleType),
            ),
        }
      : {}),
    timeout: LOAD_TIMEOUT_MS,
    /**
     * 处理异步组件加载失败，在重试上限内重试或记录失败原因。
     * @param error 加载错误对象
     * @param retry 触发重试的回调
     * @param fail 终止加载的回调
     * @param attempts 当前已尝试次数
     */
    onError(error, retry, fail, attempts) {
      if (generation !== loadGeneration) {
        fail()
        return
      }
      if (attempts <= LOAD_ATTEMPT_LIMIT) {
        retry()
        return
      }
      loadFailure.value = describeError(error)
      fail()
    },
  })
}

watch(
  () => [props.nodeId, manifest.value] as const,
  () => {
    loadGeneration += 1
    renderFailure.value = null
    loadFailure.value = null
    const loader = manifest.value?.component
    asyncComponent.value =
      loader === undefined ? null : toAsyncComponent(loader, loadGeneration)
  },
  { immediate: true },
)

watch([() => props.config, () => props.bindings], () => {
  renderFailure.value = null
})

const fallback = computed<{ title: string; detail: string } | null>(() => {
  if (manifest.value === undefined) {
    return { title: '未知模块类型', detail: props.moduleType }
  }
  if (loadFailure.value !== null) {
    return { title: '模块加载失败', detail: loadFailure.value }
  }
  if (renderFailure.value !== null) {
    return { title: '模块渲染失败', detail: renderFailure.value }
  }
  return null
})

const resolvedConfig = computed(() =>
  resolveModuleConfig(manifest.value, props.config),
)

const interaction = inject(INTERACTION_KEY, null)

const interactive = computed(
  () =>
    interaction !== null &&
    props.nodeId !== undefined &&
    interaction.hasRules(props.nodeId),
)

/**
 * 将模块触发的联动事件转发给联动运行时。
 * @param event 模块发出的联动事件
 */
function forwardInteraction(event: InteractionEvent): void {
  if (interaction === null || props.nodeId === undefined) return
  interaction.dispatch(props.nodeId, event)
}

const hostClickable = computed(
  () => manifest.value?.hostClickable === true && interactive.value,
)

/** 响应宿主点击并转发单击联动事件。 */
function onHostClick(): void {
  if (hostClickable.value) forwardInteraction({ event: 'click' })
}

/**
 * 响应宿主焦点上的回车或空格键并转发单击联动事件。
 * @param event 键盘事件对象
 */
function onHostKeydown(event: KeyboardEvent): void {
  if (!hostClickable.value || event.target !== event.currentTarget) return
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    forwardInteraction({ event: 'click' })
  }
}

const seriesSlots = useSeriesSlots({
  specs: () => manifest.value?.bindings ?? [],
  bindings: () => props.bindings ?? [],
  read: () => runtimeData.readSeries,
  epoch: () => runtimeData.seriesEpoch?.() ?? 0,
  ...(runtimeData.datasetEpoch === undefined
    ? {}
    : { datasetEpoch: runtimeData.datasetEpoch }),
})

watchEffect((onCleanup) => {
  if (props.nodeId === undefined || runtimeData.observeSeries === undefined)
    return
  onCleanup(
    runtimeData.observeSeries(
      props.nodeId,
      props.bindings ?? [],
      seriesSlots.value,
    ),
  )
})

const { evaluated, meta, overlayStatus } = useModuleEvaluation({
  manifest: () => manifest.value,
  bindings: () => props.bindings ?? [],
  nodeId: () => props.nodeId,
  read: () => {
    const base = runtimeData.readBinding()
    const series = seriesSlots.value
    return (binding, siblings, siblingSlots) =>
      series.get(binding.fieldKey) ?? base(binding, siblings, siblingSlots)
  },
  hasRenderError: () => fallback.value !== null,
  interactive: () =>
    interaction !== null && props.nodeId !== undefined
      ? interactive.value
      : undefined,
  holdActiveValue: () => interaction?.holdActiveValue === true,
  activeValue: () =>
    interaction === null || props.nodeId === undefined
      ? ''
      : interaction.activeValueOf(props.nodeId),
  connectionState: () => runtimeData.connectionState?.(),
})

const isCard = computed(() => (manifest.value?.chrome ?? 'card') === 'card')

const isChromeConfigurable = computed(
  () => manifest.value?.chromeConfigurable !== false,
)

provideOverlayChrome(() => cardVars(props.cardChrome ?? {}))

const chrome = computed(() =>
  resolveCardChrome(
    props.cardChrome,
    props.config?.__cardStyle,
    isCard.value,
    isChromeConfigurable.value,
  ),
)
</script>

<template>
  <div
    class="dt-module"
    :class="[
      chrome.classes,
      {
        'dt-module--card': chrome.isFramed,
        'dt-module--clickable': hostClickable,
      },
    ]"
    :style="chrome.style"
    :role="hostClickable ? 'button' : undefined"
    :tabindex="hostClickable ? 0 : undefined"
    @click="onHostClick"
    @keydown="onHostKeydown"
  >
    <ModuleFallback
      v-if="fallback"
      :title="fallback.title"
      :detail="fallback.detail"
    />
    <template v-else>
      <component
        :is="asyncComponent"
        v-if="asyncComponent"
        :config="resolvedConfig"
        :values="evaluated.values"
        :meta="meta"
        @interaction="forwardInteraction"
      >
        <slot />
      </component>
      <ModuleStatusOverlay
        v-if="overlayStatus !== null"
        :status="overlayStatus"
        :message="meta.errorMessage ?? ''"
      />
    </template>
    <i v-if="chrome.isFramed" class="dt-corner-b" />
    <i v-else-if="chrome.overlay.length > 0" :class="chrome.overlay">
      <i class="dt-corner-b" />
    </i>
  </div>
</template>

<style scoped lang="scss">
.dt-module {
  --card-title-ribbon: none;
  --card-title-rule-color: currentColor;
  --card-title-rule-mb: 5px;
  --card-angle: none;
  --card-projection: none;
  transform: var(--card-projection);
  rotate: var(--card-angle);
  position: relative;
  width: 100%;
  height: 100%;
  min-height: 0;
  overflow: hidden;
  --card-digit-font: initial;
  --font-digit: var(--card-digit-font, var(--font-digit-base));
  font-family: var(--card-font, inherit);
  font-size: var(--card-font-size, inherit);
  color: var(--card-text, inherit);
}

.dt-module--clickable {
  cursor: pointer;
}

.dt-module--clickable:focus-visible {
  outline: 2px solid var(--accent-primary);
  outline-offset: 1px;
}
</style>
