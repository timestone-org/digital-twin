/** @fileoverview 多特效槽位编排状态管理：增删改排、版本清单加载与撤回。 */
import type {
  EffectPlugin,
  EffectPluginDetail,
  EffectPluginManifest,
} from '@dt/contracts'
import {
  computed,
  onUnmounted,
  ref,
  shallowRef,
  type ComputedRef,
  type Ref,
} from 'vue'

import { getEffectPlugin } from '@/api/effectPlugins'
import { useRacedFetch, type RacedFetch } from '@/composables/useRacedFetch'
import { CATEGORY_LABELS } from './effectPluginHelpers'
import {
  collectVariablesForSlots,
  createPluginSlot,
  defaultCoordTransform,
  isPluginSlotModified,
  renamePluginSlot,
  reorderPluginSlots,
  resolvePluginVersionManifest,
  type DraftCoordTransform,
  type DraftPluginSlot,
} from './modelEffectComposer'

const UNDO_TIMEOUT_MS = 5000 // 移除槽位后允许撤回的时长毫秒数

/** 可撤回的已移除槽位记录。 */
export interface RemovedSlotUndo {
  slot: DraftPluginSlot
  index: number
}

/** 槽位管理器对外触发的变更通知回调。 */
export interface SlotManagerCallbacks {
  onStructuralChange: () => void
  onSlotConfigChange: (slotKey: string, config: Record<string, unknown>) => void
  onSlotVisibilityChange: (slotKey: string, visible: boolean) => void
  onVariablesSync: () => void
}

/** 槽位管理器内部共享的响应式状态集合。 */
interface SlotManagerState {
  slots: Ref<DraftPluginSlot[]>
  activeSlotKey: Ref<string>
  addPluginSlug: Ref<string>
  coordTransform: Ref<DraftCoordTransform>
  pluginDetailsById: Ref<ReadonlyMap<string, EffectPluginDetail>>
  catalogBySlug: ComputedRef<Map<string, EffectPlugin>>
  savedSlotKeys: Ref<Set<string>>
  undoEntry: Ref<RemovedSlotUndo | null>
}

/** 创建槽位版本详情异步补全器。 @param state 槽位内部状态 @param callbacks 变更通知回调 */
function createSlotHydrator(
  state: SlotManagerState,
  callbacks: SlotManagerCallbacks,
) {
  const fetchersById = new Map<string, RacedFetch>()
  const inFlightIds = new Set<string>()

  /** 判断当前槽位列表中是否存在引用指定插件 ID 的槽位。 @param pluginId 目标插件 ID */
  function slotMatchesPluginId(pluginId: string): boolean {
    return state.slots.value.some(
      (slot) =>
        (slot.pluginId ||
          state.catalogBySlug.value.get(slot.pluginSlug)?.id ||
          '') === pluginId,
    )
  }

  /** 加载单个插件详情并同步变量与结构定义。 @param id 目标插件 ID */
  function hydrateOne(id: string): Promise<void> {
    inFlightIds.add(id)
    const fetcher = fetchersById.get(id) ?? useRacedFetch()
    fetchersById.set(id, fetcher)
    return fetcher.run((signal) => getEffectPlugin(id, signal), {
      ok: (detail) => {
        const next = new Map(state.pluginDetailsById.value)
        next.set(detail.id, detail)
        state.pluginDetailsById.value = next
        callbacks.onVariablesSync()
        if (slotMatchesPluginId(detail.id)) callbacks.onStructuralChange()
      },
      fail: () => undefined,
      settled: () => {
        inFlightIds.delete(id)
      },
    })
  }

  /** 批量补全指定槽位缺失的插件版本详情。 @param targetSlots 待补全的槽位列表 */
  async function hydrateSlotVersionDetails(
    targetSlots: readonly DraftPluginSlot[],
  ): Promise<void> {
    const ids = new Set<string>()
    for (const slot of targetSlots) {
      const id =
        slot.pluginId ||
        state.catalogBySlug.value.get(slot.pluginSlug)?.id ||
        ''
      if (
        id !== '' &&
        !state.pluginDetailsById.value.has(id) &&
        !inFlightIds.has(id)
      ) {
        ids.add(id)
      }
    }
    if (ids.size === 0) return
    await Promise.all([...ids].map(hydrateOne))
  }

  /** 取消全部在途的插件详情请求。 */
  function cancel(): void {
    for (const fetcher of fetchersById.values()) fetcher.cancel()
    inFlightIds.clear()
  }

  return { hydrateSlotVersionDetails, cancel }
}

/** 创建槽位重置、新增、移除与撤回操作。 @param state 槽位内部状态 @param callbacks 变更通知回调 @param hydrator 版本详情补全器 */
function createSlotMutators(
  state: SlotManagerState,
  callbacks: SlotManagerCallbacks,
  hydrator: {
    hydrateSlotVersionDetails: (
      slots: readonly DraftPluginSlot[],
    ) => Promise<void>
    cancel: () => void
  },
) {
  let undoTimer: ReturnType<typeof setTimeout> | null = null
  /** 清理撤回定时器并清空待撤回记录。 */
  function clearUndo(): void {
    if (undoTimer !== null) {
      clearTimeout(undoTimer)
      undoTimer = null
    }
    state.undoEntry.value = null
  }
  /** 移除指定槽位并按需提供限时撤回。 @param key 目标槽位键名 */
  function removeSlot(key: string): void {
    const idx = state.slots.value.findIndex((s) => s.key === key)
    const target = idx >= 0 ? state.slots.value[idx] : undefined
    if (target === undefined) return
    const plugin = state.catalogBySlug.value.get(target.pluginSlug)
    const detailId = target.pluginId || plugin?.id || ''
    const detail =
      detailId !== '' ? state.pluginDetailsById.value.get(detailId) : undefined
    const shouldOfferUndo =
      state.savedSlotKeys.value.has(key) ||
      isPluginSlotModified(target, plugin, detail)
    state.slots.value = state.slots.value.filter((s) => s.key !== key)
    if (state.activeSlotKey.value === key) {
      state.activeSlotKey.value = state.slots.value[0]?.key ?? ''
    }
    clearUndo()
    if (shouldOfferUndo) {
      state.undoEntry.value = { slot: target, index: idx }
      undoTimer = setTimeout(() => {
        undoTimer = null
        state.undoEntry.value = null
      }, UNDO_TIMEOUT_MS)
    }
    callbacks.onVariablesSync()
    callbacks.onStructuralChange()
  }
  /** 恢复最近一次被移除的槽位及其原位置。 */
  function undoRemoveSlot(): void {
    const entry = state.undoEntry.value
    if (entry === null) return
    clearUndo()
    const next = [...state.slots.value]
    next.splice(Math.min(Math.max(0, entry.index), next.length), 0, entry.slot)
    state.slots.value = next
    state.activeSlotKey.value = entry.slot.key
    callbacks.onVariablesSync()
    callbacks.onStructuralChange()
  }
  return {
    clearUndo,
    resetSlots: (
      nextSlots: DraftPluginSlot[],
      nextCt: DraftCoordTransform,
      markSaved: boolean,
    ) => {
      clearUndo()
      hydrator.cancel()
      state.slots.value = nextSlots
      state.coordTransform.value = nextCt
      state.activeSlotKey.value = nextSlots[0]?.key ?? ''
      state.savedSlotKeys.value = markSaved
        ? new Set(nextSlots.map((s) => s.key))
        : new Set()
      void hydrator.hydrateSlotVersionDetails(nextSlots)
    },
    addSelectedPlugin: () => {
      const plugin = state.catalogBySlug.value.get(state.addPluginSlug.value)
      if (plugin === undefined) return
      const next = createPluginSlot(plugin, state.slots.value)
      state.slots.value = [...state.slots.value, next]
      state.activeSlotKey.value = next.key
      state.addPluginSlug.value = ''
      callbacks.onVariablesSync()
      callbacks.onStructuralChange()
      void hydrator.hydrateSlotVersionDetails([next])
    },
    removeSlot,
    undoRemoveSlot,
  }
}

/** 创建槽位重命名、排序、配置更新与显隐切换操作。 @param state 槽位内部状态 @param callbacks 变更通知回调 */
function createSlotEditActions(
  state: SlotManagerState,
  callbacks: SlotManagerCallbacks,
) {
  return {
    renameSlot: (key: string, label: string) => {
      state.slots.value = renamePluginSlot(state.slots.value, key, label)
    },
    reorderSlot: (key: string, direction: 'up' | 'down') => {
      const reordered = reorderPluginSlots(state.slots.value, key, direction)
      if (
        reordered.every((item, idx) => item.key === state.slots.value[idx]?.key)
      ) {
        return
      }
      state.slots.value = reordered
      callbacks.onStructuralChange()
    },
    updateActiveSlotConfig: (nextConfig: Record<string, unknown>) => {
      const key = state.activeSlotKey.value
      if (key === '') return
      state.slots.value = state.slots.value.map((s) =>
        s.key === key ? { ...s, config: nextConfig } : s,
      )
      callbacks.onSlotConfigChange(key, nextConfig)
    },
    toggleSlotEnabled: (key: string, enabled: boolean) => {
      state.slots.value = state.slots.value.map((s) =>
        s.key === key ? { ...s, defaultEnabled: enabled } : s,
      )
      callbacks.onSlotVisibilityChange(key, enabled)
    },
  }
}

/** 管理模型特效方案的插件槽位增删改排、版本清单解析与限时撤回。 @param callbacks 槽位变更通知回调 */
export function useModelSlotManager(callbacks: SlotManagerCallbacks) {
  const slots = ref<DraftPluginSlot[]>([])
  const activeSlotKey = ref('')
  const addPluginSlug = ref('')
  const coordTransform = ref<DraftCoordTransform>(defaultCoordTransform())
  const pluginsCatalog = ref<EffectPlugin[]>([])
  const pluginDetailsById = shallowRef<ReadonlyMap<string, EffectPluginDetail>>(
    new Map(),
  )
  const savedSlotKeys = ref<Set<string>>(new Set())
  const undoEntry = ref<RemovedSlotUndo | null>(null)

  const catalogBySlug = computed(
    () => new Map(pluginsCatalog.value.map((p) => [p.slug, p])),
  )
  const addPluginOptions = computed(() => [
    { value: '', label: '选择已发布特效…' },
    ...pluginsCatalog.value
      .filter((p) => p.status === 'published' || p.status === 'deprecated')
      .map((p) => ({
        value: p.slug,
        label: `${p.name}（${CATEGORY_LABELS[p.category]}）`,
      })),
  ])
  const activeSlot = computed(
    () => slots.value.find((s) => s.key === activeSlotKey.value) ?? null,
  )
  const activePlugin = computed(() =>
    activeSlot.value === null
      ? null
      : (catalogBySlug.value.get(activeSlot.value.pluginSlug) ?? null),
  )
  const activeManifest = computed<EffectPluginManifest | undefined>(() => {
    const slot = activeSlot.value
    if (slot === null) return undefined
    const plugin = catalogBySlug.value.get(slot.pluginSlug)
    const detailId = slot.pluginId || plugin?.id || ''
    const detail =
      detailId !== '' ? pluginDetailsById.value.get(detailId) : undefined
    return resolvePluginVersionManifest(plugin, detail, slot.pluginVersion)
  })
  const aggregatedVariables = computed(() =>
    collectVariablesForSlots(
      slots.value,
      catalogBySlug.value,
      pluginDetailsById.value,
    ),
  )

  const state: SlotManagerState = {
    slots,
    activeSlotKey,
    addPluginSlug,
    coordTransform,
    pluginDetailsById,
    catalogBySlug,
    savedSlotKeys,
    undoEntry,
  }
  const hydrator = createSlotHydrator(state, callbacks)
  const mutators = createSlotMutators(state, callbacks, hydrator)
  const editors = createSlotEditActions(state, callbacks)

  onUnmounted(() => {
    mutators.clearUndo()
    hydrator.cancel()
  })

  return {
    slots,
    activeSlotKey,
    addPluginSlug,
    coordTransform,
    pluginsCatalog,
    pluginDetailsById,
    catalogBySlug,
    addPluginOptions,
    activeSlot,
    activePlugin,
    activeManifest,
    aggregatedVariables,
    undoEntry,
    ...mutators,
    ...editors,
  }
}
