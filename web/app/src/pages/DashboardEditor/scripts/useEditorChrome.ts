/**
 * @fileoverview 管理大屏页面设置面的吸附、栅格、外观缺省与联动规则状态，并提供同步至元数据草稿的写入口。
 */
import { computed, provide, ref, watch, type ComputedRef, type Ref } from 'vue'
import type {
  CardChrome,
  DashboardPayload,
  InteractionRule,
} from '@dt/contracts'
import { reconcileSetActiveGroups } from '@dt/runtime'

import {
  normalizeEditorGrid,
  normalizeSnapConfig,
  type EditorGridConfig,
  type SnapConfig,
} from '@/features/dashboard/canvasSnap'
import {
  EDITOR_CANVAS_CARD_KEY,
  EDITOR_PROJECT_ID_KEY,
} from '@/features/dashboard/editorContext'
import { clampDesignExtent } from '@/features/dashboard/designExtent'
import { parseInteractionRules } from '@/features/dashboard/interactionRules'
import type { EditorMeta } from './useEditorMeta'

/** 大屏页面设置面的响应式状态与写入口。 */
export interface EditorChrome {
  snap: Ref<SnapConfig>
  grid: Ref<EditorGridConfig>
  /** 大屏联动规则列表。 */
  rules: ComputedRef<InteractionRule[]>
  /** 大屏级卡片外观缺省配置。 */
  card: ComputedRef<Record<string, unknown>>
  setSnap: (patch: Partial<SnapConfig>) => void
  setGrid: (patch: Partial<EditorGridConfig>) => void
  setField: (
    key: 'name' | 'description' | 'designWidth' | 'designHeight',
    value: string | number | null,
  ) => void
  setCard: (card: CardChrome) => void
  setInteractions: (rules: InteractionRule[]) => void
}

/**
 * 将未知配置值规整为浅拷贝对象。
 * @param raw 原始配置值
 */
function bagOf(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {}
  return { ...raw }
}

/**
 * 从大屏载荷中提取编辑器吸附与栅格配置片段。
 * @param payload 大屏载荷
 */
function editorSectionOf(payload: DashboardPayload): {
  snap?: Partial<SnapConfig>
  grid?: Partial<EditorGridConfig>
} {
  const raw = payload.chromeJson.editor
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw)
    ? raw
    : {}
}

/**
 * 将页面设置标量字段写入元数据草稿。
 * @param meta 元数据草稿控制器
 * @param key 待更新字段名
 * @param value 字段新值
 */
function writeField(
  meta: EditorMeta,
  key: 'name' | 'description' | 'designWidth' | 'designHeight',
  value: string | number | null,
): void {
  if (key === 'description') {
    meta.setField('description', typeof value === 'string' ? value : null)
    return
  }
  if (key === 'name') {
    if (typeof value === 'string') meta.setField('name', value)
    return
  }
  if (typeof value === 'number') meta.setField(key, clampDesignExtent(value))
}

/**
 * 构建直接写入元数据草稿的字段、外观与联动规则修改方法。
 * @param meta 元数据草稿控制器
 */
function metaWriters(
  meta: EditorMeta,
): Pick<EditorChrome, 'setField' | 'setCard' | 'setInteractions'> {
  return {
    setField: (key, value) => {
      writeField(meta, key, value)
    },
    setCard: (card) => {
      meta.setChromeSection(
        'card',
        Object.keys(card).length === 0 ? undefined : card,
      )
    },
    setInteractions: (rules) => {
      const next = reconcileSetActiveGroups(rules, () => null)
      meta.setChromeSection(
        'interactions',
        next.length === 0 ? undefined : next,
      )
    },
  }
}

/**
 * 从元数据草稿派生联动规则与整屏卡片外观缺省配置。
 * @param meta 元数据草稿控制器
 */
function draftSections(meta: EditorMeta): Pick<EditorChrome, 'rules' | 'card'> {
  return {
    rules: computed(() =>
      meta.draft.value === null
        ? []
        : parseInteractionRules(meta.draft.value.chromeJson),
    ),
    card: computed(() => bagOf(meta.draft.value?.chromeJson.card)),
  }
}

/**
 * 初始化页面设置面状态，并向子组件提供项目与整屏外观上下文。
 * @param dashboard 当前大屏载荷引用
 * @param meta 元数据草稿控制器
 */
export function useEditorChrome(
  dashboard: Ref<DashboardPayload | null>,
  meta: EditorMeta,
): EditorChrome {
  const snap = ref(normalizeSnapConfig(null))
  const grid = ref(normalizeEditorGrid(null))
  const { rules, card } = draftSections(meta)

  provide(
    EDITOR_PROJECT_ID_KEY,
    computed(() => dashboard.value?.projectId ?? null),
  )

  provide(
    EDITOR_CANVAS_CARD_KEY,
    computed(() => meta.draft.value?.chromeJson.card),
  )

  watch(
    () => dashboard.value?.id ?? null,
    () => {
      const current = dashboard.value
      const section = current === null ? {} : editorSectionOf(current)
      snap.value = normalizeSnapConfig(section.snap ?? null)
      grid.value = normalizeEditorGrid(section.grid ?? null)
    },
    { immediate: true },
  )

  /** 将当前吸附与栅格配置写入元数据草稿。 */
  function persist(): void {
    meta.setChromeSection('editor', {
      snap: snap.value,
      grid: grid.value,
    })
  }

  return {
    snap,
    grid,
    rules,
    card,
    setSnap: (patch) => {
      snap.value = normalizeSnapConfig({ ...snap.value, ...patch })
      persist()
    },
    setGrid: (patch) => {
      grid.value = normalizeEditorGrid({ ...grid.value, ...patch })
      persist()
    },
    ...metaWriters(meta),
  }
}
