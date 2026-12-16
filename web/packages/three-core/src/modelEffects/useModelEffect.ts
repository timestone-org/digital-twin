/**
 * @fileoverview TwinScene 内的模型特效组合式封装：托管加载、同步实时值并提供运行态快捷控制。
 */
import type { TwinModelEffect, TwinModelEffectValues } from '@dt/twin-config'
import type * as THREE from 'three'
import { computed, ref, shallowRef, type ComputedRef, type Ref } from 'vue'

import { ModelEffectHost } from './effectHost'
import type { EffectActiveScenario, ModelEffectUserOverrides } from './runtime'
import type { EffectThemeSpec, ModelEffectPackage } from './schema'

export interface ModelEffectDockController {
  visible: ComputedRef<boolean>
  activeScenario: ComputedRef<EffectActiveScenario | null>
  themes: ComputedRef<readonly EffectThemeSpec[]>
  activeTheme: ComputedRef<string>
  hasXray: ComputedRef<boolean>
  xray: ComputedRef<boolean>
  layers: ComputedRef<
    readonly { key: string; label: string; enabled: boolean }[]
  >
  setTheme: (key: string) => void
  toggleXray: () => void
  toggleLayer: (key: string) => void
}

export interface ModelEffectComposable {
  dock: ModelEffectDockController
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
}

interface DockState {
  pkg: Ref<ModelEffectPackage | null>
  activeScenario: Ref<EffectActiveScenario | null>
  themeOverride: Ref<string | undefined>
  xrayOverride: Ref<boolean | undefined>
  layerOverrides: Ref<Record<string, boolean>>
}

function resolveLayerItems(
  options: UseModelEffectOptions,
  state: DockState,
): readonly { key: string; label: string; enabled: boolean }[] {
  const pkg = state.pkg.value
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
  return layers.map((layer) => ({
    key: layer.key,
    label: layer.label,
    enabled:
      state.layerOverrides.value[layer.key] ??
      cfg[layer.key] ??
      scnSpec?.layerOverrides[layer.key] ??
      layer.defaultEnabled,
  }))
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
  const visible = computed(
    () =>
      options.config().enabled &&
      options.config().showControls &&
      state.pkg.value !== null &&
      (activeScenario.value !== null ||
        themes.value.length > 0 ||
        hasXray.value ||
        layers.value.length > 0),
  )
  return {
    visible,
    activeScenario,
    themes,
    activeTheme,
    hasXray,
    xray,
    layers,
    setTheme: (key) => ((state.themeOverride.value = key), sync()),
    toggleXray: () => ((state.xrayOverride.value = !xray.value), sync()),
    toggleLayer: (key) => {
      const cur = layers.value.find((item) => item.key === key)?.enabled ?? true
      state.layerOverrides.value = {
        ...state.layerOverrides.value,
        [key]: !cur,
      }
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
  return {
    dock: buildDock(options, state, sync),
    sync,
    clear: () => host.clear(),
    update: (deltaS) => host.update(deltaS),
    dispose: () => host.dispose(),
  }
}
