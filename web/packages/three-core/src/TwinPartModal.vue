<script setup lang="ts">
/** @fileoverview 部件详情弹窗组件，集成装配导航、独立模型预览、视角调整与读数卡片。 */
import type {
  TwinPart,
  TwinPanel,
  TwinPartFieldValues,
  TwinPartValues,
  TwinFocusView,
} from '@dt/twin-config'
import { detailPanelOf, partAssembly } from '@dt/twin-config'
import { DtButton, DtModal, useOverlayChrome } from '@dt/ui'
import type * as THREE from 'three'
import {
  computed,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
  type CSSProperties,
} from 'vue'

import { createFrameClock } from './frameClock'
import TwinPanelPreview from './TwinPanelPreview.vue'
import { createPartPreview, type PartPreview } from './partPreview'
import type { SceneRendererFactory } from './sceneCore'
import TwinPartAssemblyRail from './TwinPartAssemblyRail.vue'
import TwinPartSectionHead from './TwinPartSectionHead.vue'

const props = defineProps<{
  /** 打开的那个部件，也是装配的顶；null = 弹窗关着。 */
  part: TwinPart | null
  /** 全部部件；装配清单按它建。 */
  panels?: readonly TwinPanel[]
  parts: readonly TwinPart[]
  /** 装配栏里正看着谁；空串 = 看打开的那个自己。 */
  currentId: string
  /** 详情字段实时值，键是 `<部件 id>::<字段 key>`。 */
  values: TwinPartFieldValues
  /** 部件状态染色那一路，装配栏的连接轨用它上色。 */
  partValues: TwinPartValues
  /** 取这个部件在模型里的对象；模型没加载时给空数组。 */
  objectsOf: (partId: string) => readonly THREE.Object3D[]
  /** 模型预览渲染器工厂。 */
  rendererFactory?: SceneRendererFactory
  /** 在编辑器里直接调整并应用独立模型视角。 */
  editable?: boolean
  /** 模型与材质重建版本号。 */
  revision?: number
}>()

const emit = defineEmits<{
  close: []
  select: [partId: string]
  viewChange: [{ partId: string; view: TwinFocusView | null }]
}>()

const stageRef = ref<HTMLDivElement | null>(null)
let preview: PartPreview | null = null
let observer: ResizeObserver | null = null
let frameHandle = 0
const clock = createFrameClock()
/** 说要画模型，模型里却一个对应节点都找不到。 */
const stageEmpty = ref(false)
const previewReady = ref(false)

const isOpen = computed(() => props.part !== null)

/** 这个部件与它的全部后代，深度优先；只有它自己时不摆装配栏。 */
const assembly = computed(() =>
  props.part === null ? [] : partAssembly(props.parts, props.part.id),
)
const hasAssembly = computed(() => assembly.value.length > 1)

/** 当前查看的装配部件；未命中时回退到打开的根部件。 */
const current = computed<TwinPart | null>(() => {
  const root = props.part
  if (root === null) return null
  const hit = assembly.value.find((node) => node.part.id === props.currentId)
  return hit?.part ?? root
})
const currentPartId = computed(() => current.value?.id ?? '')

const title = computed(() => {
  const part = current.value
  if (part === null) return ''
  return part.detail.title === '' ? part.name : part.detail.title
})

const dataPanel = computed(
  () => current.value && detailPanelOf(current.value, props.panels),
)
const dashboardTable = computed(
  () => current.value?.detail.tableLayout === true,
)
const overlayChrome = useOverlayChrome()
const viewportScale = ref(1)
watch(
  isOpen,
  (open, _, onCleanup) => {
    if (!open) return
    /** 根据当前窗口尺寸更新弹窗缩放比例。 */
    const measureViewport = () => {
      viewportScale.value = Math.min(
        window.innerWidth / 1920,
        window.innerHeight / 1080,
      )
    }
    measureViewport()
    window.addEventListener('resize', measureViewport)
    onCleanup(() => window.removeEventListener('resize', measureViewport))
  },
  { immediate: true },
)
const scaledTable = computed(
  () => dashboardTable.value && props.part?.detail.scaleWithViewport === true,
)

const bodyStyle = computed<CSSProperties>(() => {
  const detail = props.part?.detail
  if (!detail) return {}
  return {
    ...(scaledTable.value
      ? { '--tp-preview-height': `${detail.modelHeight}px` }
      : {}),
    '--tp-stage-height':
      detail.scaleWithViewport && !scaledTable.value
        ? `${detail.modelHeight / 10.8}dvh`
        : `${detail.modelHeight}px`,
  }
})

const shellStyle = computed<CSSProperties>(() => {
  const style = dataPanel.value?.style
  if (!style) return {}
  if (dashboardTable.value)
    return {
      '--card-title-ribbon': 'block',
      '--card-title-rule-display': 'block',
      '--card-title-text-flex': '0 1 auto',
      '--card-title-size': '17px',
      '--card-bg': 'var(--surface-panel)',
      '--tp-accent': 'var(--accent-primary)',
      '--tp-bg': 'var(--card-bg)',
      ...overlayChrome(),
      ...(scaledTable.value ? { zoom: viewportScale.value } : {}),
    }
  /**
   * 将颜色配置值解析为可用的 CSS 颜色。
   * @param value 配置的颜色值或令牌名
   * @param fallback 默认兜底颜色
   */
  const color = (value: string, fallback: string) =>
    value.startsWith('--') ? `var(${value})` : value || fallback
  return {
    '--tp-accent': color(style.accent, 'var(--accent-primary)'),
    '--tp-bg': color(style.background, 'var(--surface-overlay)'),
    borderColor:
      'color-mix(in srgb,var(--tp-accent) 40%,var(--border-default))',
    background:
      'linear-gradient(150deg,color-mix(in srgb,var(--tp-accent) 6%,transparent),transparent 50%),var(--tp-bg)',
  }
})
const width = computed(() => {
  const detail = props.part?.detail
  if (!detail) return '0px'
  return detail.scaleWithViewport && !scaledTable.value
    ? `clamp(320px,${detail.width / 19.2}vw,100%)`
    : `${detail.width}px`
})
const showModel = computed(() => current.value?.detail.showModel === true)
const noFields = computed(() => current.value?.detail.fields.length === 0)

/**
 * 获取当前部件及其后代在场景中对应的模型对象列表。
 * @param part 目标部件配置
 */
function stageObjects(part: TwinPart): readonly THREE.Object3D[] {
  return partAssembly(props.parts, part.id).flatMap((node) =>
    props.objectsOf(node.part.id),
  )
}

/** 同步预览画布尺寸。 */
function measure(): void {
  const stage = stageRef.value
  if (stage === null) return
  preview?.measure(stage.clientWidth, stage.clientHeight)
}

/**
 * 推进一帧独立模型预览渲染。
 * @param now 当前帧时间戳
 */
function tick(now: number): void {
  preview?.frame(clock.tick(now))
  frameHandle = requestAnimationFrame(tick)
}

/** 停止并释放当前独立模型预览。 */
function stopPreview(): void {
  if (frameHandle !== 0) cancelAnimationFrame(frameHandle)
  frameHandle = 0
  observer?.disconnect()
  observer = null
  preview?.dispose()
  preview = null
  previewReady.value = false
  stageEmpty.value = false
}

/** 按当前部件配置启动独立模型预览。 */
function startPreview(): void {
  const stage = stageRef.value
  const part = current.value
  if (stage === null || part === null || !part.detail.showModel) return
  const objects = stageObjects(part)
  stageEmpty.value = objects.length === 0
  if (objects.length === 0) return
  preview = createPartPreview({
    container: stage,
    objects,
    autoRotate: props.editable !== true && part.detail.autoRotate,
    allowPan: props.editable === true,
    view: part.detail.view,
    ...(props.rendererFactory === undefined
      ? {}
      : { renderer: props.rendererFactory }),
  })
  previewReady.value = preview !== null
  if (preview === null) return
  observer = new ResizeObserver(measure)
  observer.observe(stage)
  measure()
  clock.reset()
  frameHandle = requestAnimationFrame(tick)
}

/** 按最新部件与配置状态重建独立模型预览。 */
function rebuild(): void {
  stopPreview()
  startPreview()
}

/** 将当前预览视角应用为部件详情视角草稿。 */
function useCurrentView(): void {
  const part = current.value
  if (props.editable !== true || preview === null || part === null) return
  emit('viewChange', { partId: part.id, view: preview.snapshot() })
}

/** 恢复部件详情预览的默认视角并清空自定义视角。 */
function restoreDefaultView(): void {
  const part = current.value
  if (props.editable !== true || preview === null || part === null) return
  preview.frameDefault()
  emit('viewChange', { partId: part.id, view: null })
}

watch([current, () => props.editable, () => props.revision], rebuild, {
  flush: 'post',
})

onMounted(rebuild)

onBeforeUnmount(() => {
  stopPreview()
})
</script>

<template>
  <DtModal
    :model-value="isOpen"
    :title="title"
    :description="current?.detail.subtitle ?? ''"
    :width="width"
    :panel-style="shellStyle"
    :variant="dashboardTable ? 'dashboard' : 'dialog'"
    inherit-theme
    @update:model-value="emit('close')"
  >
    <div
      class="twin-part-modal"
      :class="{ 'twin-part-modal--table': dashboardTable }"
      :style="bodyStyle"
    >
      <div
        class="twin-part-modal__grid"
        :class="{ 'is-split': hasAssembly }"
        data-test="part-modal-grid"
      >
        <TwinPartAssemblyRail
          v-if="hasAssembly"
          :nodes="assembly"
          :current-id="currentPartId"
          :values="partValues"
          @select="emit('select', $event)"
        />
        <div class="twin-part-modal__detail">
          <div
            v-if="editable && showModel"
            class="twin-part-modal__view-actions"
          >
            <DtButton
              size="sm"
              variant="soft"
              :disabled="!previewReady"
              data-test="part-view-save"
              @click="useCurrentView"
            >
              使用当前视角
            </DtButton>
            <DtButton
              size="sm"
              variant="ghost"
              :disabled="!previewReady"
              data-test="part-view-reset"
              @click="restoreDefaultView"
            >
              恢复默认视角
            </DtButton>
            <p>应用到草稿后，保存场景生效</p>
          </div>
          <section v-show="showModel" class="twin-part-modal__preview">
            <TwinPartSectionHead
              :table-layout="dashboardTable"
              title="部件模型"
              :hint="
                stageEmpty
                  ? ''
                  : editable
                    ? '拖动旋转 · 右键平移 · 滚轮缩放'
                    : '拖动旋转 · 滚轮缩放'
              "
            />
            <div
              v-show="!stageEmpty"
              ref="stageRef"
              class="twin-part-modal__stage"
              data-test="part-modal-stage"
            />
            <p
              v-if="stageEmpty"
              class="twin-part-modal__stage twin-part-modal__blank"
              data-test="part-modal-stage-empty"
            >
              当前模型中未找到该部件关联的节点
            </p>
          </section>
          <section class="twin-part-modal__readings">
            <TwinPartSectionHead
              :table-layout="dashboardTable"
              title="部件读数"
              :hint="`${current?.detail.fields.length ?? 0} 项参数`"
            />
            <TwinPanelPreview
              v-if="dataPanel"
              v-show="!noFields"
              :tabindex="noFields ? -1 : 0"
              :detail-layout="true"
              :table-layout="dashboardTable"
              :panel="dataPanel"
              :values="values"
              class="twin-part-modal__data"
              data-test="part-modal-data"
              aria-label="部件读数"
            />
            <p
              v-if="noFields"
              class="twin-part-modal__blank"
              data-test="part-modal-no-fields"
            >
              尚未配置部件读数
            </p>
          </section>
        </div>
      </div>
    </div>
  </DtModal>
</template>

<style scoped lang="scss" src="./styles/partModal.scss" />
