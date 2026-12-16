/**
 * @fileoverview TwinScene 内的模型特效组合式封装：托管加载、同步实时值并提供运行态快捷控制。
 */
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

export interface ModelEffectDockLayer {
  readonly key: string
  readonly label: string
  readonly enabled: boolean
  readonly status?: EffectPluginRunStatus
  readonly error?: string
}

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

export interface ModelEffectComposable {
  dock: ModelEffectDockController
  legendEntries: ComputedRef<readonly TwinLegendEntry[]>
  sync: () => void
  clear: () => void
  update: (deltaS: number) => void
  dispose: () => void
}

export interface UseModelEffectOptions {
  root: () => THREE.Object3D | null
  asset: () => string
  config: () => TwinModelEffect
  values: () => TwinModelEffectValues | undefined
  simulation?: () => Readonly<Record<string, number>> | undefined
  /** 大屏节点级控制条开关覆盖；undefined 时沿用 `config().showControls`。 */
  showControlsOverride?: () => boolean | undefined
}

interface DockState {
  pkg: Ref<ModelEffectPackage | null>
  activeScenario: Ref<EffectActiveScenario | null>
  diagnostics: Ref<readonly EffectPluginDiagnostic[]>
  loadError: Ref<string | null>
  themeOverride: Ref<string | undefined>
  xrayOverride: Ref<boolean | undefined>
  layerOverrides: Ref<Record<string, boolean>>
}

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

/** 挂在 TwinScene 里的模型特效状态与控制句柄。 */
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
