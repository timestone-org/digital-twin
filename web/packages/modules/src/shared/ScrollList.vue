<script setup lang="ts">
/**
 * @fileoverview 列表与表格通用的自动滚动容器组件；内容溢出且允许动效时循环滚动并支持悬停暂停，
 * 否则提供原生滚动。
 */
import {
  computed,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
  type CSSProperties,
} from 'vue'

const props = withDefaults(
  defineProps<{
    /** 列表条目总数，用于计算滚动周期。 */
    itemCount: number
    autoScroll?: boolean
    secondsPerItem?: number
  }>(),
  { autoScroll: true, secondsPerItem: 3 },
)

defineSlots<{ default: (scope: { isDuplicate: boolean }) => unknown }>()

const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)' // 减少动态偏好媒体查询
const MIN_DURATION_S = 4 // 单圈最短滚动秒数
const OVERFLOW_TOLERANCE_PX = 1 // 溢出判定的像素容差

const viewportRef = ref<HTMLElement | null>(null)
const copyRef = ref<HTMLElement | null>(null)
const contentHeight = ref(0)
const viewportHeight = ref(0)
const isMotionReduced = ref(false)

let observer: ResizeObserver | null = null
let motionQuery: MediaQueryList | null = null
let measureFrame = 0

/** 测量内容与视口高度。 */
function measure(): void {
  contentHeight.value = copyRef.value?.scrollHeight ?? 0
  viewportHeight.value = viewportRef.value?.clientHeight ?? 0
}

/**
 * 响应减少动态偏好的变化。
 * @param event 媒体查询变化事件
 */
function onMotionChange(event: MediaQueryListEvent): void {
  isMotionReduced.value = event.matches
}

const isOverflowing = computed(
  () => contentHeight.value > viewportHeight.value + OVERFLOW_TOLERANCE_PX,
)

/** 是否启用自动循环滚动。 */
const isRolling = computed(
  () =>
    props.autoScroll &&
    isOverflowing.value &&
    props.itemCount > 0 &&
    !isMotionReduced.value,
)

const durationS = computed(() =>
  Math.max(MIN_DURATION_S, props.itemCount * props.secondsPerItem),
)

const trackStyle = computed<CSSProperties | undefined>(() =>
  isRolling.value
    ? {
        '--dt-scroll-distance': `-${contentHeight.value}px`,
        animationDuration: `${durationS.value}s`,
      }
    : undefined,
)

onMounted(() => {
  measure()
  motionQuery = window.matchMedia(REDUCED_MOTION_QUERY)
  isMotionReduced.value = motionQuery.matches
  motionQuery.addEventListener('change', onMotionChange)
  observer = new ResizeObserver(measure)
  if (viewportRef.value !== null) observer.observe(viewportRef.value)
  if (copyRef.value !== null) observer.observe(copyRef.value)
})

watch(
  () => props.itemCount,
  () => {
    if (measureFrame !== 0) cancelAnimationFrame(measureFrame)
    measureFrame = requestAnimationFrame(() => {
      measureFrame = 0
      measure()
    })
  },
)

onBeforeUnmount(() => {
  observer?.disconnect()
  observer = null
  motionQuery?.removeEventListener('change', onMotionChange)
  motionQuery = null
  if (measureFrame !== 0) cancelAnimationFrame(measureFrame)
  measureFrame = 0
})
</script>

<template>
  <div
    ref="viewportRef"
    class="dt-scrolllist"
    :class="{ 'dt-scrolllist--static': !isRolling }"
  >
    <div
      class="dt-scrolllist__track"
      :class="{ 'dt-scrolllist__track--anim': isRolling }"
      :style="trackStyle"
    >
      <div ref="copyRef" class="dt-scrolllist__copy">
        <slot :is-duplicate="false" />
      </div>
      <div v-if="isRolling" class="dt-scrolllist__copy" aria-hidden="true">
        <slot :is-duplicate="true" />
      </div>
    </div>
  </div>
</template>

<style scoped lang="scss">
.dt-scrolllist {
  position: relative;
  overflow: hidden;
  height: 100%;
  min-height: 0;
}

.dt-scrolllist--static {
  overflow-y: auto;
}

.dt-scrolllist__track {
  display: flex;
  flex-direction: column;
}

.dt-scrolllist__track--anim {
  animation-name: dt-scroll-marquee;
  animation-timing-function: linear;
  animation-iteration-count: infinite;
  will-change: transform;
}

.dt-scrolllist:hover .dt-scrolllist__track--anim {
  animation-play-state: paused;
}

.dt-scrolllist__copy {
  flex: none;
}
</style>
