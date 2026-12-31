<script setup lang="ts">
/**
 * @fileoverview 卡片部件动态渲染器，按档名分派对应组件并提供失败占位。
 */
import {
  computed,
  defineAsyncComponent,
  onBeforeUnmount,
  onErrorCaptured,
  ref,
  shallowRef,
  watch,
  type Component,
} from 'vue'

import { partConfigOf } from './define'
import { getCardPart } from './registry'
import type { CardCellView, CardPartDefinition, CardPartMeta } from './types'

const props = defineProps<{
  /** 部件档名。 */
  kind: string
  /** 当前部件配置行。 */
  row: Readonly<Record<string, unknown>>
  cell: CardCellView
  meta: CardPartMeta
}>()

const LOAD_ATTEMPT_LIMIT = 1 // 异步加载最大重试次数
const LOAD_TIMEOUT_MS = 15_000 // 异步加载超时毫秒数

const definition = computed(() => getCardPart(props.kind))
const part = computed(() => partConfigOf(props.kind, props.row))

const renderFailure = ref<string | null>(null)
const loadFailure = ref<string | null>(null)
const loaded = shallowRef<Component | null>(null)
let loadGeneration = 0

onBeforeUnmount(() => {
  loadGeneration += 1
})

/**
 * 将未知错误值转换为可读错误信息。
 * @param error 捕获到的异常值
 */
function describeError(error: unknown): string {
  if (error instanceof Error) return error.message
  return typeof error === 'string' ? error : '未知错误'
}

/**
 * 将部件加载器包装为可渲染的异步组件并处理加载失败。
 * @param loader 部件组件的异步加载器
 * @param generation 当前加载请求代号
 */
function toAsync(
  loader: CardPartDefinition['component'],
  generation: number,
): Component {
  return defineAsyncComponent({
    loader: async () => (await loader()).default,
    timeout: LOAD_TIMEOUT_MS,
    /**
     * 处理异步组件加载异常，决定重试或记录失败。
     * @param error 加载异常
     * @param retry 触发重试的回调
     * @param fail 标记加载失败的回调
     * @param attempts 已尝试次数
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

onErrorCaptured((error) => {
  renderFailure.value = describeError(error)
  return false
})

watch(
  definition,
  (found) => {
    loadGeneration += 1
    renderFailure.value = null
    loadFailure.value = null
    loaded.value =
      found === undefined ? null : toAsync(found.component, loadGeneration)
  },
  { immediate: true },
)

watch(
  () => [props.row, props.cell.values] as const,
  () => {
    renderFailure.value = null
  },
)

/** 当前部件无法渲染时的提示文本。 */
const excuse = computed<string | null>(() => {
  if (definition.value === undefined) return `没有「${props.kind}」这种部件`
  if (loadFailure.value !== null) return '部件没加载出来'
  if (renderFailure.value !== null) return '部件渲染失败'
  return null
})
</script>

<template>
  <span v-if="excuse !== null" class="cp-fallback" :title="excuse">
    {{ excuse }}
  </span>
  <component
    :is="loaded"
    v-else-if="loaded !== null"
    :part="part"
    :cell="cell"
    :meta="meta"
  />
</template>

<style scoped lang="scss">
.cp-fallback {
  display: inline-flex;
  align-items: center;
  padding: 0 4px;
  border: 1px dashed var(--state-danger);
  border-radius: var(--radius-sm);
  color: var(--state-danger);
  font-size: 11px;
  line-height: 1.6;
}
</style>
