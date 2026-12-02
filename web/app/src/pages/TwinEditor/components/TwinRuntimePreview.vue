<script setup lang="ts">
/**
 * @fileoverview 配置预览里的「运行态」那一页：按这块孪生在大屏上的宽高比，用运行态
 * 那一条渲染链画当前草稿——看到的就是它最终在大屏上的样子。
 *
 * ⚠ 走 `ModuleRenderer` 而不是在这里照着运行态再拼一遍：标题、场景工具条、
 * 结构树、部件详情、按距离的显隐与自动旋转全都长在模块里，拼第二遍必然漂，
 * 漂了以后预览里看到的就不是大屏上的那一份。
 * ⚠ 内容按**设计像素**铺开再整体缩放：直接渲染进一个小框的话，16px 的标题
 * 在小框里占的比例远大于大屏上，字号、边距这类配置全看不准。
 * ⚠ 外层只在切到这一页时挂它：3D 预览自带一个 WebGL 上下文并把模型再解析一遍，
 * 常挂着等于整页把模型显存吃两份。
 */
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
  /** 被编辑的大屏节点；null = 还没读出来。 */
  node: DashboardNodePayload | null
  /**
   * 编辑器内存里的这份配置。
   * ⚠ 必须是不带左栏眼睛那层临时显隐的原配置：眼睛只属于本次编辑，
   * 把它套进预览会让「大屏上到底看不看得见」问错人。
   */
  config: TwinConfig | null
  /** 当前这一份绑定，含还没保存的草稿。 */
  bindings: readonly BindingView[]
  /** 取绑定读取器；每次求值都会重新调它。 */
  readBinding: () => BindingValueReader
}>()

const { stage, cardChrome } = useSubEditorAppearance(() => props.dashboard)

// 预览与编辑视口共用同一条取数：同一份绑定、同一个读取器、同一个订阅
provideRuntimeData({ readBinding: () => props.readBinding() })

/** 宿主还没量出宽度时先按这么宽画，像素。 */
const INITIAL_WIDTH = 320
/** 预览框的高度上限，像素；竖长的格子到这儿就不再长高。 */
const MAX_HEIGHT = 520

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

/** 内容按设计像素铺开，再整体缩到预览框那么大。 */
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

  // 尺寸靠右，读数与标题不会挤在一起
  &__size {
    flex: 1;
    font-size: var(--font-size-caption);
    color: var(--text-secondary);
    font-variant-numeric: tabular-nums;
  }

  // ⚠ 必须裁掉：里面那层按设计像素铺开，缩放前比这个框大得多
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
