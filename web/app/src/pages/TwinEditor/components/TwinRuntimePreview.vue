<script setup lang="ts">
/** @fileoverview 运行态预览面板，按目标大屏比例展示当前草稿的运行效果。 */
import type { BindingView, DashboardNodePayload } from '@dt/contracts'
import { getModule } from '@dt/modules'
import {
  ModuleRenderer,
  provideRuntimeData,
  type BindingValueReader,
} from '@dt/runtime'
import type { TwinConfig } from '@dt/twin-config'
import { DtNotice } from '@dt/ui'
import {
  computed,
  ref,
  onMounted,
  onBeforeUnmount,
  type CSSProperties,
} from 'vue'

import { twinRuntimePreviewOf } from '../scripts/runtimePreview'
import {
  isUsableTargetSize,
  previewBoxOf,
  type TwinTargetSize,
} from '../scripts/targetFrame'

import {
  useSubEditorAppearance,
  type SubEditorAppearance,
} from '@/features/dashboard/useSubEditorAppearance'

const props = defineProps<{
  dashboard?: SubEditorAppearance | null | undefined
  /** 被编辑的大屏节点。 */
  node: DashboardNodePayload | null
  /** 编辑器当前内存中的孪生配置。 */
  config: TwinConfig | null
  /** 当前绑定列表（含未保存草稿）。 */
  bindings: readonly BindingView[]
  /** 获取实时绑定值读取器。 */
  readBinding: () => BindingValueReader
}>()

const { stage, cardChrome } = useSubEditorAppearance(() => props.dashboard)

provideRuntimeData({ readBinding: () => props.readBinding() })

const INITIAL_WIDTH = 320 // 宿主宽度未测量时的初始宽度（像素）
const MAX_HEIGHT = 520 // 预览框最大高度（像素）

const hostRef = ref<HTMLDivElement | null>(null)
const hostWidth = ref(INITIAL_WIDTH)
let observer: ResizeObserver | null = null
onMounted(() => {
  const host = hostRef.value
  if (host === null) return
  observer = new ResizeObserver(() => {
    if (host.clientWidth > 0) hostWidth.value = host.clientWidth
  })
  observer.observe(host)
})
onBeforeUnmount(() => observer?.disconnect())

const target = computed<TwinTargetSize | undefined>(() =>
  props.node === null
    ? undefined
    : { width: props.node.w, height: props.node.h },
)

const box = computed(() => {
  const size = target.value
  if (!isUsableTargetSize(size)) return null
  return previewBoxOf(size, { width: hostWidth.value, height: MAX_HEIGHT })
})

const preview = computed(() =>
  twinRuntimePreviewOf(props.node, props.config, getModule),
)

const boxStyle = computed<CSSProperties | undefined>(() =>
  box.value === null
    ? undefined
    : { width: `${box.value.width}px`, height: `${box.value.height}px` },
)

/** 计算按设计像素缩放的预览舞台样式。 */
const stageStyle = computed<CSSProperties | undefined>(() => {
  const size = target.value
  const current = box.value
  if (size === undefined || current === null) return undefined
  return {
    width: `${size.width}px`,
    height: `${size.height}px`,
    transform: `scale(${current.scale})`,
    transformOrigin: 'top left',
  }
})

const sizeLabel = computed(() => {
  const size = target.value
  return size === undefined ? '' : `${size.width} × ${size.height}`
})
</script>

<template>
  <div ref="hostRef" class="twin-preview">
    <div class="twin-preview__panel">
      <header class="twin-preview__bar">
        <span class="twin-preview__name">运行态预览</span>
        <span class="twin-preview__size">{{ sizeLabel }}</span>
      </header>

      <div
        v-if="preview !== null && box !== null"
        class="twin-preview__box"
        :style="boxStyle"
        data-test="preview-box"
      >
        <div
          ref="stage"
          class="twin-preview__stage"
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
      <DtNotice v-else intent="neutral">
        无法获取模块信息或画布尺寸，暂时无法预览。
      </DtNotice>
    </div>
  </div>
</template>

<style scoped lang="scss">
.twin-preview {
  position: relative;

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
    padding: 6px 10px;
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
    overflow: hidden;
    background: var(--surface-sunken);
  }

  &__stage {
    position: absolute;
    top: 0;
    left: 0;
  }
}
</style>
