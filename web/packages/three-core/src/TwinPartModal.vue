<script setup lang="ts">
/**
 * @fileoverview 部件详情弹窗：装配导航、独立模型预览与自适应读数卡片。
 * 场景生命周期与字段契约见 docs/TWIN_PART_INTERACTION_DESIGN.md。
 */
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
  /** 渲染器工厂；测试里换成 headless 替身。 */
  rendererFactory?: SceneRendererFactory
  /** 在编辑器里直接调整并应用独立模型视角。 */
  editable?: boolean
  /** 主场景部件材质或模型重建版本；变化时重建独立预览以释放作废句柄。 */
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

/**
 * 现在看的是哪个部件。
 * ⚠ 找不到就退回打开的那一个，绝不给 null：弹窗开着而当前件是空的话，卡片与
 * 画布整份不建，而屏幕上只是一块空白。
 */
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

/** 舞台上克隆哪些对象：当前件自己，加上它收着的全部后代。 */
function stageObjects(part: TwinPart): readonly THREE.Object3D[] {
  return partAssembly(props.parts, part.id).flatMap((node) =>
    props.objectsOf(node.part.id),
  )
}

function measure(): void {
  const stage = stageRef.value
  if (stage === null) return
  preview?.measure(stage.clientWidth, stage.clientHeight)
}

function tick(now: number): void {
  preview?.frame(clock.tick(now))
  frameHandle = requestAnimationFrame(tick)
}

function stopPreview(): void {
  // ⚠ 没在跑就别叫：`cancelAnimationFrame(0)` 虽然无害，但会让「卸载时到底停了
  //   几个循环」这类断言数不清是谁停的
  if (frameHandle !== 0) cancelAnimationFrame(frameHandle)
  frameHandle = 0
  observer?.disconnect()
  observer = null
  preview?.dispose()
  preview = null
  previewReady.value = false
  stageEmpty.value = false
}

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

/**
 * 换部件（或开关弹窗、在装配栏里换一行）时整份重来。
 * ⚠ 必须 `flush: 'post'`：弹窗的 DOM 由 `v-if` 建出来，默认时机跑的话两个 ref
 * 都还是 null，卡片与画布整份不建——而它不报任何错。
 * ⚠ 换配置时主场景会重建部件材质，预览里克隆的那份材质随之作废，所以这里按
 * **部件引用**重来而不是只在开关时重来。
 */
function rebuild(): void {
  stopPreview()
  startPreview()
}

function useCurrentView(): void {
  const part = current.value
  if (props.editable !== true || preview === null || part === null) return
  emit('viewChange', { partId: part.id, view: preview.snapshot() })
}

function restoreDefaultView(): void {
  const part = current.value
  if (props.editable !== true || preview === null || part === null) return
  preview.frameDefault()
  emit('viewChange', { partId: part.id, view: null })
}

watch([current, () => props.editable, () => props.revision], rebuild, {
  flush: 'post',
})

// ⚠ 不用 `immediate: true` 代替这一句：那一档是在 setup 里同步跑的，那时弹窗的
// DOM 还没建出来，两个 ref 都是 null，卡片与画布整份不建——而它不报任何错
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
