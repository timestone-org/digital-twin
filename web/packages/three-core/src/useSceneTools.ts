/**
 * @fileoverview 场景工具的运行态：搜索定位、截图、剖切、两点测量的状态与动作。
 * 纯算的那一半在 `@dt/twin-config/sceneTools`，这里只做与 three 和 DOM 的绑定。
 */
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

/**
 * 工具条从宿主取这套状态。
 * ⚠ 走 provide 而不是 prop：里面几个 ref 是**给人改的**（搜索词、剖切轴），
 * 当成 prop 传下去，改它长得跟改 prop 一模一样，人和 lint 都分不出来。
 */
export const SCENE_TOOLS_KEY: InjectionKey<SceneTools> = Symbol('twin:tools')

/** 搜索结果最多列这么多条；超出的部分如实告知，不静默砍。 */
const SEARCH_LIMIT = 12

export interface SceneToolsOptions {
  core: () => SceneCore | null
  /** 视口元素，射线拾取要拿它换算屏幕坐标。 */
  element: () => HTMLElement | null
  config: () => TwinConfig
  /** 当前模型的节点索引，搜索取材与定位都要它。 */
  nodeIndex: () => NodeIndex
  /** 截图文件名用的标题。 */
  title: () => string
  /** 手动定位，交给宿主接管正在运行的镜头。 */
  focusBox: (core: SceneCore, box: Box3) => void
  /** 运行态补充图例条目（如模型特效工况与主题配色）。 */
  extraLegend?: () => readonly TwinLegendEntry[]
}

export interface SceneTools {
  query: Ref<string>
  /** 搜索命中，已截断。 */
  hits: ComputedRef<readonly TwinSearchHit[]>
  /** 命中总数；大于 `hits.length` 时界面上要说还有多少条没显示。 */
  total: ComputedRef<number>
  legend: ComputedRef<ReturnType<typeof collectSceneLegend>>
  clipAxis: Ref<TwinClipAxis>
  /** 沿轴的归一化位置 [0,1]。 */
  clipRatio: Ref<number>
  measuring: Ref<boolean>
  /** 图例浮层开着没有。 */
  legendOpen: Ref<boolean>
  /** 两点测量的结果距离；还没测满两点时是 NaN。 */
  measured: ComputedRef<number>
  pointCount: ComputedRef<number>
  /** 把镜头飞到这条命中的几何上。 */
  locate: (hit: TwinSearchHit) => boolean
  /** 模型或摆放变了：按当前轴与位置重算剖切面；没开剖切时什么都不做。 */
  reapplyClipping: () => void
  /** 导出当前画面为 PNG。 */
  screenshot: () => Promise<void>
  toggleMeasure: () => void
  /**
   * 测量模式下把这一下收成一个测点，并告诉宿主「这一下我截走了」。
   * ⚠ 没打中模型也算截获：测量开着时点空白处不该顺手触发部件联动。
   */
  interceptClick: (event: PointerEvent) => boolean
}

type Point = [number, number, number]

/** 场景里的颜色语义：能流、部件染色与运行态模型特效图例。 */
function legendOf(options: SceneToolsOptions): TwinLegendEntry[] {
  const config = options.config()
  return collectSceneLegend(
    config.flows,
    config.parts,
    options.extraLegend?.() ?? [],
  )
}

/** 剖切的状态与重算。 */
function useClipping(
  options: SceneToolsOptions,
): Pick<SceneTools, 'clipAxis' | 'clipRatio' | 'reapplyClipping'> {
  const clipAxis = ref<TwinClipAxis>('none')
  const clipRatio = ref(0.5)
  const clip = (): void =>
    applyClipping(options.core(), clipAxis.value, clipRatio.value)

  // ⚠ 轴或位置一改就重算：交给宿主去调的话，漏一处的表现是「拖了滑块没反应」
  watch([clipAxis, clipRatio], clip)

  return {
    clipAxis,
    clipRatio,
    reapplyClipping: () => {
      if (clipAxis.value !== 'none') clip()
    },
  }
}

/** 跟踪当前测点并同步到场景。 */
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
      // 关掉测量就清点：留着上一次的两点，下次打开会看到一条来历不明的距离
      points.value = []
    },

    interceptClick: (event: PointerEvent) => {
      const core = options.core()
      const element = options.element()
      if (!measuring.value || core === null || element === null) return false
      const hit = pickIntersection(event, element, core.camera, core.modelRoot)
      // 已经有两点了就从头开始量，而不是往后堆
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
 * 装上场景工具。
 * @param options 场景内核、配置、节点索引与标题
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

/** 按当前取材搜一遍；取材含模型索引里的节点名，那一路断了就搜不到未登记的几何。 */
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
