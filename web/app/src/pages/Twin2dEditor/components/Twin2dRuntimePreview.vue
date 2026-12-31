<script setup lang="ts">
/**
 * @fileoverview 画布角落的运行态画中画预览面板，按大屏模块比例渲染当前草稿与实时读数状态。
 */
import type { BindingView, DashboardNodePayload } from '@dt/contracts'
import { getModule } from '@dt/modules'
import { ModuleRenderer, provideRuntimeData } from '@dt/runtime'
import { TWIN_2D_CONFIG_KEY } from '@dt/twin2d'
import type { Twin2dConfig } from '@dt/twin2d'
import { DtButton, DtNotice, DtIconButton } from '@dt/ui'
import { computed, ref } from 'vue'
import type { CSSProperties } from 'vue'

import { TWIN_2D_LIVE_STATE_TEXT } from '../scripts/useTwin2dLiveValues'
import type { Twin2dLiveValues } from '../scripts/useTwin2dLiveValues'

import {
  useSubEditorAppearance,
  type SubEditorAppearance,
} from '@/features/dashboard/useSubEditorAppearance'

const props = defineProps<{
  dashboard?: SubEditorAppearance | null | undefined
  /** 被编辑的大屏节点；null = 还没读出来。 */
  node: DashboardNodePayload | null
  /** 编辑器当前草稿配置。 */
  config: Twin2dConfig | null
  /** 当前绑定列表，含未保存草稿。 */
  bindings: readonly BindingView[]
  /** 当前页面的实时读数状态。 */
  live: Twin2dLiveValues
}>()

const { stage, cardChrome } = useSubEditorAppearance(() => props.dashboard)

// 注入运行态读数读取器
provideRuntimeData({ readBinding: () => props.live.readBinding() })

const open = ref(false)
const wide = ref(false)

// 预览框尺寸上限（像素）
const LIMITS = {
  pip: { width: 320, height: 220 },
  wide: { width: 760, height: 520 },
} as const

/** 大屏目标尺寸（像素）；不可用时为 null。 */
const target = computed(() => {
  const node = props.node
  if (node === null || node.w <= 0 || node.h <= 0) return null
  return { width: node.w, height: node.h }
})

/** 等比缩放后的预览框尺寸与倍率。 */
const box = computed(() => {
  const size = target.value
  if (size === null) return null
  const limit = wide.value ? LIMITS.wide : LIMITS.pip
  const scale = Math.min(limit.width / size.width, limit.height / size.height)
  return {
    width: Math.round(size.width * scale),
    height: Math.round(size.height * scale),
    scale,
  }
})

/** 预览模块配置对象；节点、草稿或模块不可用时为 null。 */
const preview = computed(() => {
  const node = props.node
  const draft = props.config
  if (node === null || draft === null) return null
  const manifest = getModule(node.moduleType)
  if (manifest === undefined) return null
  const key = manifest.subEditor?.configKey ?? TWIN_2D_CONFIG_KEY
  return {
    nodeId: node.id,
    moduleType: node.moduleType,
    config: { ...node.configJson, [key]: draft },
  }
})

const boxStyle = computed<CSSProperties | undefined>(() =>
  box.value === null
    ? undefined
    : { width: `${box.value.width}px`, height: `${box.value.height}px` },
)

/** 内容按设计像素铺开，再整体缩到画中画那么大。 */
const stageStyle = computed<CSSProperties | undefined>(() => {
  const size = target.value
  const current = box.value
  if (size === null || current === null) return undefined
  return {
    width: `${size.width}px`,
    height: `${size.height}px`,
    transform: `scale(${current.scale})`,
    transformOrigin: 'top left',
  }
})

const sizeLabel = computed(() => {
  const size = target.value
  return size === null ? '' : `${size.width} × ${size.height}`
})

/** 取数取不取得到，照实写一句；绑了点位就把「收到几个」也报出来。 */
const liveLabel = computed(() => {
  const text = TWIN_2D_LIVE_STATE_TEXT[props.live.state.value]
  const { bound, received } = props.live.tally.value
  return bound === 0 ? text : `${text} · ${received}/${bound}`
})
</script>

<template>
  <div class="twin2d-preview">
    <DtIconButton
      v-if="!open"
      size="sm"
      variant="soft"
      intent="neutral"
      data-test="open-preview"
      icon="eye"
      label="运行态预览"
      @click="open = true"
    />

    <div v-else class="twin2d-preview__panel">
      <header class="twin2d-preview__bar">
        <span class="twin2d-preview__name">运行态预览</span>
        <span class="twin2d-preview__size">{{ sizeLabel }}</span>
        <DtButton
          size="xs"
          variant="ghost"
          intent="neutral"
          :icon="wide ? 'minus' : 'plus'"
          :aria-label="wide ? '收回画中画' : '放大画中画'"
          :title="wide ? '收回画中画' : '放大画中画'"
          data-test="toggle-wide"
          @click="wide = !wide"
        />
        <DtButton
          size="xs"
          variant="ghost"
          intent="neutral"
          icon="close"
          aria-label="关闭预览"
          title="关闭预览"
          data-test="close-preview"
          @click="open = false"
        />
      </header>

      <div
        v-if="preview !== null && box !== null"
        class="twin2d-preview__box"
        :style="boxStyle"
        data-test="preview-box"
      >
        <div
          ref="stage"
          class="twin2d-preview__stage"
          :class="{
            'dt-dashboard-stage bg-surface-base text-text-primary': dashboard,
          }"
          :style="stageStyle"
        >
          <ModuleRenderer
            :module-type="preview.moduleType"
            :config="preview.config"
            :card-chrome="cardChrome"
            :bindings="bindings"
            :node-id="preview.nodeId"
            :get-manifest="getModule"
          />
        </div>
      </div>
      <DtNotice v-else intent="neutral" data-test="preview-blocked">
        无法获取模块或其在大屏中的尺寸，暂不支持预览。
      </DtNotice>

      <p
        class="twin2d-preview__live"
        :data-state="live.state.value"
        data-test="preview-live"
      >
        {{ liveLabel }}
      </p>
    </div>
  </div>
</template>

<style scoped lang="scss">
.twin2d-preview {
  position: absolute;
  top: 12px;
  right: 12px;
  z-index: var(--z-sticky);

  &__panel {
    display: flex;
    flex-direction: column;
    overflow: hidden;
    background: var(--surface-raised);
    border: 1px solid var(--border-default);
    border-radius: var(--radius-md);
    box-shadow: var(--fx-shadow-menu);
    animation: dt-overlay-enter var(--motion-enter) var(--motion-ease-enter);
  }

  &__bar {
    display: flex;
    gap: 8px;
    align-items: center;
    padding: 4px 4px 4px 10px;
    border-bottom: 1px solid var(--border-subtle);
  }

  &__name {
    font-size: 12px;
    color: var(--text-primary);
  }

  &__size {
    flex: 1;
    font-size: var(--font-size-caption);
    color: var(--text-secondary);
    font-variant-numeric: tabular-nums;
  }

  &__box {
    position: relative;
    flex: none;
    overflow: hidden;
    background: var(--surface-sunken);
  }

  &__stage {
    position: absolute;
    top: 0;
    left: 0;
  }

  &__live {
    max-width: 320px;
    padding: 4px 10px 6px;
    font-size: var(--font-size-caption);
    color: var(--state-warning-on-surface);
    border-top: 1px solid var(--border-subtle);

    &[data-state='live'] {
      color: var(--text-secondary);
    }
  }
}
</style>
