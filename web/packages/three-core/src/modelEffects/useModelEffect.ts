/** @fileoverview 场景内模型特效组合式封装，负责特效托管、状态同步与快捷控制。 */
import type {
  TwinLegendEntry,
  TwinModelEffect,
  TwinModelEffectValues,
} from '@dt/twin-config'
import type * as THREE from 'three'
import { computed, ref, shallowRef, type ComputedRef, type Ref } from 'vue'

import { ModelEffectHost } from './effectHost'
import type {
  EffectPluginDiagnostic,
  EffectPluginRunStatus,
} from './pluginTypes'
import type { EffectActiveScenario, ModelEffectUserOverrides } from './runtime'
import type { EffectThemeSpec, ModelEffectPackage } from './schema'

/** 模型特效控制条中的单个图层状态项。 */
export interface ModelEffectDockLayer {
  readonly key: string
  readonly label: string
  readonly enabled: boolean
  readonly status?: EffectPluginRunStatus
  readonly error?: string
}

/** 模型特效运行态控制条控制器接口。 */
export interface ModelEffectDockController {
  visible: ComputedRef<boolean>
  activeScenario: ComputedRef<EffectActiveScenario | null>
  themes: ComputedRef<readonly EffectThemeSpec[]>
  activeTheme: ComputedRef<string>
  hasXray: ComputedRef<boolean>
  xray: ComputedRef<boolean>
  layers: ComputedRef<readonly ModelEffectDockLayer[]>
  hasManualOverride: ComputedRef<boolean>
  loadError: ComputedRef<string | null>
  setTheme: (key: string) => void
  toggleXray: () => void
  toggleLayer: (key: string) => void
  resetOverrides: () => void
}

/** 模型特效组合式函数返回句柄。 */
export interface ModelEffectComposable {
  dock: ModelEffectDockController
  legendEntries: ComputedRef<readonly TwinLegendEntry[]>
  sync: () => void
  clear: () => void
  update: (deltaS: number) => void
  dispose: () => void
}

/** 模型特效组合式函数配置选项。 */
export interface UseModelEffectOptions {
  root: () => THREE.Object3D | null
  asset: () => string
  config: () => TwinModelEffect
  values: () => TwinModelEffectValues | undefined
  simulation?: () => Readonly<Record<string, number>> | undefined
  // 节点级控制条显隐覆盖回调
  showControlsOverride?: () => boolean | undefined
}

/** 控制条内部响应式状态集合。 */
interface DockState {
  pkg: Ref<ModelEffectPackage | null>
  activeScenario: Ref<EffectActiveScenario | null>
  diagnostics: Ref<readonly EffectPluginDiagnostic[]>
  loadError: Ref<string | null>
  themeOverride: Ref<string | undefined>
  xrayOverride: Ref<boolean | undefined>
  layerOverrides: Ref<Record<string, boolean>>
}

/**
 * 汇总特效包图层与插件槽位的当前显隐及诊断状态。
 * @param options 组合式配置选项
 * @param state 内部响应式状态
 */
function resolveLayerItems(
  options: UseModelEffectOptions,
  state: DockState,
): readonly ModelEffectDockLayer[] {
  const pkg = state.pkg.value
  const diagByKey = new Map(state.diagnostics.value.map((d) => [d.key, d]))
  const layers: readonly {
    key: string
    label: string
    defaultEnabled: boolean
  }[] = [
    ...(pkg?.layers ?? []),
    ...(pkg?.plugins ?? []).map((p) => ({
      key: p.key,
      label: p.label,
      defaultEnabled: p.defaultEnabled,
    })),
  ]
  const cfg = options.config().layerOverrides
  const activeKey = state.activeScenario.value?.key
  const scnSpec =
    activeKey === undefined
      ? undefined
      : pkg?.scenarios.find((s) => s.key === activeKey)
  return layers.map((layer) => {
    const diag = diagByKey.get(layer.key)
    const enabled =
      state.layerOverrides.value[layer.key] ??
      cfg[layer.key] ??
      scnSpec?.layerOverrides[layer.key] ??
      layer.defaultEnabled
    const base: ModelEffectDockLayer = {
      key: layer.key,
      label: layer.label,
      enabled,
      ...(diag !== undefined ? { status: diag.status } : {}),
      ...(diag?.error !== undefined ? { error: diag.error } : {}),
    }
    return base
  })
}

/**
 * 构建模型特效运行态快捷控制条控制器。
 * @param options 组合式配置选项
 * @param state 内部响应式状态
 * @param sync 状态同步触发函数
 */
function buildDock(
  options: UseModelEffectOptions,
  state: DockState,
  sync: () => void,
): ModelEffectDockController {
  const activeScenario = computed(() => state.activeScenario.value)
  const themes = computed<readonly EffectThemeSpec[]>(
    () => state.pkg.value?.themes ?? [],
  )
  const activeTheme = computed(() => {
    const picked = state.themeOverride.value ?? options.config().theme
    return picked !== '' ? picked : (themes.value[0]?.key ?? '')
  })
  const hasXray = computed(() => state.pkg.value?.xray != null)
  const xray = computed(() => state.xrayOverride.value ?? options.config().xray)
  const layers = computed(() => resolveLayerItems(options, state))
  const hasManualOverride = computed(
    () =>
      state.themeOverride.value !== undefined ||
      state.xrayOverride.value !== undefined ||
      Object.keys(state.layerOverrides.value).length > 0,
  )
  const loadError = computed(() => state.loadError.value)
  const visible = computed(() => {
    const showControls =
      options.showControlsOverride?.() ?? options.config().showControls
    return (
      options.config().enabled &&
      showControls &&
      state.pkg.value !== null &&
      (activeScenario.value !== null ||
        themes.value.length > 0 ||
        hasXray.value ||
        layers.value.length > 0)
    )
  })
  return {
    visible,
    activeScenario,
    themes,
    activeTheme,
    hasXray,
    xray,
    layers,
    hasManualOverride,
    loadError,
    setTheme: (key) => ((state.themeOverride.value = key), sync()),
    toggleXray: () => ((state.xrayOverride.value = !xray.value), sync()),
    toggleLayer: (key) => {
      const target = layers.value.find((item) => item.key === key)
      if (target?.status === 'error') return
      const cur = target?.enabled ?? true
      state.layerOverrides.value = {
        ...state.layerOverrides.value,
        [key]: !cur,
      }
      sync()
    },
    resetOverrides: () => {
      state.themeOverride.value = undefined
      state.xrayOverride.value = undefined
      state.layerOverrides.value = {}
      sync()
    },
  }
}

/**
 * 创建绑定到场景节点的模型特效状态与控制句柄。
 * @param options 组合式配置选项
 */
export function useModelEffect(
  options: UseModelEffectOptions,
): ModelEffectComposable {
  const state: DockState = {
    pkg: shallowRef<ModelEffectPackage | null>(null),
    activeScenario: shallowRef<EffectActiveScenario | null>(null),
    diagnostics: shallowRef<readonly EffectPluginDiagnostic[]>([]),
    loadError: ref<string | null>(null),
    themeOverride: ref<string | undefined>(undefined),
    xrayOverride: ref<boolean | undefined>(undefined),
    layerOverrides: ref<Record<string, boolean>>({}),
  }
  const host = new ModelEffectHost(
    (loaded) => {
      state.pkg.value = loaded
      state.themeOverride.value = undefined
      state.xrayOverride.value = undefined
      state.layerOverrides.value = {}
    },
    (scenario) => {
      state.activeScenario.value = scenario
    },
    {
      onDiagnosticsChange: (diags) => {
        state.diagnostics.value = diags
      },
      onError: (msg) => {
        state.loadError.value = msg
      },
    },
  )
  /** 将当前模型、配置、实时值与交互覆盖项同步至特效宿主。 */
  const sync = (): void => {
    const overrides: ModelEffectUserOverrides = {}
    if (state.themeOverride.value !== undefined)
      overrides.theme = state.themeOverride.value
    if (state.xrayOverride.value !== undefined)
      overrides.xray = state.xrayOverride.value
    if (Object.keys(state.layerOverrides.value).length > 0)
      overrides.layerOverrides = state.layerOverrides.value
    const sim = options.simulation?.()
    if (sim !== undefined && Object.keys(sim).length > 0)
      overrides.varOverrides = sim
    host.sync(
      options.root(),
      options.asset(),
      options.config(),
      options.values(),
      overrides,
    )
  }
  const legendEntries = computed<readonly TwinLegendEntry[]>(() => {
    const pkg = state.pkg.value
    if (!options.config().enabled || pkg === null) return []
    const entries: TwinLegendEntry[] = []
    for (const scenario of pkg.scenarios) {
      if (scenario.label.trim() === '' || scenario.color.trim() === '') continue
      entries.push({
        group: '模型特效',
        label: scenario.label,
        token: null,
        color: scenario.color,
      })
    }
    for (const theme of pkg.themes) {
      if (theme.label.trim() === '' || theme.swatch.trim() === '') continue
      entries.push({
        group: '模型特效',
        label: theme.label,
        token: null,
        color: theme.swatch,
      })
    }
    return entries
  })
  return {
    dock: buildDock(options, state, sync),
    legendEntries,
    sync,
    clear: () => host.clear(),
    update: (deltaS) => host.update(deltaS),
    dispose: () => host.dispose(),
  }
}
