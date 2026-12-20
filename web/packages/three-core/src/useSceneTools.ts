/** @fileoverview 运行态场景工具状态管理，提供搜索定位、截图、剖切、图例与两点测量。 */
import type {
  TwinConfig,
  TwinLegendEntry,
  TwinSearchHit,
} from '@dt/twin-config'
import {
  collectSceneLegend,
  measureDistance,
  searchSceneEntities,
  type TwinClipAxis,
} from '@dt/twin-config'
import {
  computed,
  ref,
  watch,
  type ComputedRef,
  type InjectionKey,
  type Ref,
} from 'vue'

import type { Box3 } from 'three'
import type { NodeIndex } from './nodeIndex'
import { pickIntersection } from './partPicking'
import {
  applyClipping,
  boxOfNames,
  drawMeasurement,
  saveScreenshot,
} from './sceneToolOps'
import type { SceneCore } from './sceneCore'

/** 场景工具状态注入键。 */
export const SCENE_TOOLS_KEY: InjectionKey<SceneTools> = Symbol('twin:tools')

const SEARCH_LIMIT = 12 // 搜索结果最大返回条数

/** 场景工具初始化选项。 */
export interface SceneToolsOptions {
  core: () => SceneCore | null
  /** 视口根元素获取器。 */
  element: () => HTMLElement | null
  config: () => TwinConfig
  /** 当前模型节点索引获取器。 */
  nodeIndex: () => NodeIndex
  /** 导出截图使用的标题获取器。 */
  title: () => string
  /** 定位包围盒时的镜头聚焦回调。 */
  focusBox: (core: SceneCore, box: Box3) => void
  /** 运行态额外图例条目获取器。 */
  extraLegend?: () => readonly TwinLegendEntry[]
}

/** 场景工具对外状态与动作契约。 */
export interface SceneTools {
  query: Ref<string>
  /** 截断后的搜索命中列表。 */
  hits: ComputedRef<readonly TwinSearchHit[]>
  /** 搜索命中总数。 */
  total: ComputedRef<number>
  legend: ComputedRef<ReturnType<typeof collectSceneLegend>>
  clipAxis: Ref<TwinClipAxis>
  /** 沿剖切轴的归一化位置。 */
  clipRatio: Ref<number>
  measuring: Ref<boolean>
  /** 图例浮层展开状态。 */
  legendOpen: Ref<boolean>
  /** 两点测距结果，不足两点时为 NaN。 */
  measured: ComputedRef<number>
  pointCount: ComputedRef<number>
  /** 定位镜头到指定搜索命中对象。 */
  locate: (hit: TwinSearchHit) => boolean
  /** 按当前剖切参数重新应用剖切面。 */
  reapplyClipping: () => void
  /** 导出当前场景截图。 */
  screenshot: () => Promise<void>
  toggleMeasure: () => void
  /** 在测量模式下拦截点击并记录测点。 */
  interceptClick: (event: PointerEvent) => boolean
}

/** 三维空间测点坐标元组。 */
type Point = [number, number, number]

/**
 * 汇总当前场景配置与运行态补充的图例条目。
 * @param options 场景工具依赖选项
 */
function legendOf(options: SceneToolsOptions): TwinLegendEntry[] {
  const config = options.config()
  return collectSceneLegend(
    config.flows,
    config.parts,
    options.extraLegend?.() ?? [],
  )
}

/**
 * 管理剖切轴向、位置状态及重算逻辑。
 * @param options 场景工具依赖选项
 */
function useClipping(
  options: SceneToolsOptions,
): Pick<SceneTools, 'clipAxis' | 'clipRatio' | 'reapplyClipping'> {
  const clipAxis = ref<TwinClipAxis>('none')
  const clipRatio = ref(0.5)
  /** 将当前剖切参数应用到场景。 */
  const clip = (): void =>
    applyClipping(options.core(), clipAxis.value, clipRatio.value)

  watch([clipAxis, clipRatio], clip)

  return {
    clipAxis,
    clipRatio,
    reapplyClipping: () => {
      if (clipAxis.value !== 'none') clip()
    },
  }
}

/**
 * 管理两点测量状态、测点拾取与场景标注同步。
 * @param options 场景工具依赖选项
 */
function useMeasurement(options: SceneToolsOptions) {
  const measuring = ref(false)
  const points = ref<readonly Point[]>([])
  watch(points, (next, _, onCleanup) => {
    const core = options.core()
    if (core !== null && next.length > 0)
      onCleanup(drawMeasurement(core, options.element(), next))
  })
  return {
    measuring,
    measured: computed(() =>
      measureDistance(points.value[0] ?? null, points.value[1] ?? null),
    ),
    pointCount: computed(() => points.value.length),
    toggleMeasure: () => {
      measuring.value = !measuring.value
      points.value = []
    },

    interceptClick: (event: PointerEvent) => {
      const core = options.core()
      const element = options.element()
      if (!measuring.value || core === null || element === null) return false
      const hit = pickIntersection(event, element, core.camera, core.modelRoot)
      if (hit !== null) {
        const next: Point = [hit.point.x, hit.point.y, hit.point.z]
        points.value =
          points.value.length >= 2 ? [next] : [...points.value, next]
      }
      return true
    },
  }
}

/**
 * 创建运行态场景工具控制器。
 * @param options 场景核心、配置、节点索引与标题依赖
 */
export function useSceneTools(options: SceneToolsOptions): SceneTools {
  const query = ref('')
  const result = computed(() => search(options, query.value))
  return {
    query,
    legendOpen: ref(false),
    hits: computed(() => result.value.hits),
    total: computed(() => result.value.total),
    legend: computed(() => legendOf(options)),
    ...useClipping(options),
    ...useMeasurement(options),
    locate: (hit) => {
      const core = options.core()
      const box = boxOfNames(options.nodeIndex(), hit.nodes)
      if (core === null || box === null || box.isEmpty()) return false
      options.focusBox(core, box)
      options.element()?.focus({ preventScroll: true })
      return true
    },
    screenshot: () => saveScreenshot(options.core(), options.title()),
  }
}

/**
 * 按关键字检索场景部件与命名节点。
 * @param options 场景工具依赖选项
 * @param query 搜索关键字
 */
function search(
  options: SceneToolsOptions,
  query: string,
): { hits: TwinSearchHit[]; total: number } {
  return searchSceneEntities(
    query,
    {
      parts: options.config().parts,
      namedNodes: options.nodeIndex().namedNodes,
    },
    SEARCH_LIMIT,
  )
}
