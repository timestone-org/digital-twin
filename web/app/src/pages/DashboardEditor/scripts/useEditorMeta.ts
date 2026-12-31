/** @fileoverview 管理大屏元数据草稿的编辑、脏状态判定、保存回包同步与重载重置。 */
import { computed, shallowRef, watch, type ComputedRef, type Ref } from 'vue'
import type { DashboardPayload } from '@dt/contracts'

/** 大屏元数据可编辑草稿快照。 */
export interface EditorMetaDraft {
  name: string
  description: string | null
  designWidth: number
  designHeight: number
  themeJson: Record<string, unknown>
  chromeJson: Record<string, unknown>
}

/** 大屏元数据草稿状态与变更操作接口。 */
export interface EditorMeta {
  draft: Ref<EditorMetaDraft | null>
  isDirty: ComputedRef<boolean>
  /** 修改单个标量元数据字段。 */
  setField: <K extends 'name' | 'description' | 'designWidth' | 'designHeight'>(
    key: K,
    value: EditorMetaDraft[K],
  ) => void
  /** 替换外观配置的指定分节，传入 undefined 时移除该分节。 */
  setChromeSection: (section: string, value: unknown) => void
  /** 设置单屏主题标识，传入 null 恢复跟随系统。 */
  setTheme: (id: string | null) => void
  /** 替换整份主题配置。 */
  setThemeJson: (themeJson: Record<string, unknown>) => void
  /** 生成待提交的元数据快照，无变更时返回 null。 */
  toPatch: () => EditorMetaDraft | null
  /** 接纳保存回包，仅在草稿未产生新修改时更新草稿。 */
  acceptSaved: (payload: DashboardPayload, submitted: EditorMetaDraft) => void
  /** 使用大屏载荷重置草稿与基线。 */
  reset: (payload: DashboardPayload) => void
}

/**
 * 从大屏载荷生成可编辑元数据草稿。
 * @param payload 大屏数据载荷
 */
function draftOf(payload: DashboardPayload): EditorMetaDraft {
  return {
    name: payload.name,
    description: payload.description,
    designWidth: payload.designWidth,
    designHeight: payload.designHeight,
    themeJson: { ...payload.themeJson },
    chromeJson: JSON.parse(JSON.stringify(payload.chromeJson)) as Record<
      string,
      unknown
    >,
  }
}

/**
 * 生成用于脏状态与快照比较的元数据规范化指纹。
 * @param draft 待比较的元数据草稿
 */
function serialized(draft: EditorMetaDraft | null): string {
  if (draft === null) return ''
  const themeJson = Object.fromEntries(
    Object.entries(draft.themeJson).sort(([left], [right]) =>
      left.localeCompare(right),
    ),
  )
  return JSON.stringify({ ...draft, themeJson })
}

/**
 * 构建元数据草稿的字段与配置写入方法，外观分节传入 undefined 时移除对应分节。
 * @param draft 元数据草稿引用
 */
function draftWriters(
  draft: Ref<EditorMetaDraft | null>,
): Pick<
  EditorMeta,
  'setField' | 'setChromeSection' | 'setTheme' | 'setThemeJson'
> {
  return {
    setField: (key, value) => {
      if (draft.value === null) return
      draft.value = { ...draft.value, [key]: value }
    },
    setChromeSection: (section, value) => {
      const current = draft.value
      if (current === null) return
      const rest = { ...current.chromeJson }
      delete rest[section]
      draft.value = {
        ...current,
        chromeJson: value === undefined ? rest : { ...rest, [section]: value },
      }
    },
    setTheme: (id) => {
      const current = draft.value
      if (current === null) return
      const themeJson = { ...current.themeJson }
      if (id === null) delete themeJson.__base
      else themeJson.__base = id
      draft.value = { ...current, themeJson }
    },
    setThemeJson: (themeJson) => {
      if (draft.value === null) return
      draft.value = { ...draft.value, themeJson: { ...themeJson } }
    },
  }
}

/**
 * 根据当前草稿与基线生成待提交的元数据快照，无变更时返回 null。
 * @param draft 当前元数据草稿
 * @param baseline 已保存基线的快照指纹
 */
function patchOf(
  draft: EditorMetaDraft | null,
  baseline: string,
): EditorMetaDraft | null {
  if (draft === null || serialized(draft) === baseline) return null
  return {
    name: draft.name,
    description: draft.description,
    designWidth: draft.designWidth,
    designHeight: draft.designHeight,
    themeJson: draft.themeJson,
    chromeJson: draft.chromeJson,
  }
}

/**
 * 管理指定大屏的元数据草稿生命周期与脏状态检测。
 * @param dashboard 当前大屏数据载荷引用
 */
export function useEditorMeta(
  dashboard: Ref<DashboardPayload | null>,
): EditorMeta {
  const draft = shallowRef<EditorMetaDraft | null>(null)
  const baseline = shallowRef('')

  /**
   * 使用大屏载荷重置元数据草稿与基线。
   * @param payload 大屏数据载荷
   */
  function reset(payload: DashboardPayload): void {
    draft.value = draftOf(payload)
    baseline.value = serialized(draft.value)
  }

  /**
   * 接纳保存结果更新基线，仅在草稿未产生新修改时替换草稿。
   * @param payload 保存后的大屏数据载荷
   * @param submitted 本次提交时的草稿快照
   */
  function acceptSaved(
    payload: DashboardPayload,
    submitted: EditorMetaDraft,
  ): void {
    const saved = draftOf(payload)
    if (serialized(draft.value) === serialized(submitted)) draft.value = saved
    baseline.value = serialized(saved)
  }

  watch(
    () => dashboard.value?.id ?? null,
    () => {
      const current = dashboard.value
      if (current === null) {
        draft.value = null
        baseline.value = ''
        return
      }
      reset(current)
    },
    { immediate: true },
  )

  const isDirty = computed(() => serialized(draft.value) !== baseline.value)

  return {
    draft,
    isDirty,
    ...draftWriters(draft),
    toPatch: () => patchOf(draft.value, baseline.value),
    acceptSaved,
    reset,
  }
}
