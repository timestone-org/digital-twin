/** @fileoverview 孪生编辑器与 3D 视口间的拾取、定点放置与机位快照操作。 */
import type {
  TwinConfig,
  TwinDistanceRef,
  TwinFocusView,
  Vec3,
} from '@dt/twin-config'
import { computed, ref, watch, type ComputedRef, type Ref } from 'vue'

import { roundVec3 } from './coordFrame'
import type { TwinEditorActions } from './twinEditorActions'
import { TWIN_ENTITY_LABELS } from './types'
import type { TwinEntityKind, TwinPlaceableKind, TwinSelection } from './types'

/** 相机快照：位置、目标点与视场角。 */
type CameraPose = { position: Vec3; target: Vec3; fov: number }

/** 3D 视口对外暴露的交互命令接口。 */
export interface TwinViewportHandle {
  isolatePart?: (id: string | null) => void
  restoreView?: (pose: CameraPose) => void
  focus: (selection: TwinSelection) => void
  snapshot: () => CameraPose
  measureDistance: (ref: TwinDistanceRef) => number | null
  /** 返回视口宿主元素。 */
  stageEl: () => HTMLElement | null
}

/** 视口拾取、放置与机位采集操作集合。 */
export interface TwinViewportOps {
  /** 绑定至视口组件的实例引用。 */
  viewportRef: Ref<TwinViewportHandle | null>
  /** 当前等待的拾取模式；未拾取时为 null。 */
  pickMode: ComputedRef<'node' | 'position' | null>
  /** 是否正处于拾取状态。 */
  isPicking: ComputedRef<boolean>
  /** 新建实体放置模式下的提示文案。 */
  placementHint: ComputedRef<string | undefined>
  requestPick: (what: 'node' | 'position') => void
  /** 发起位置拾取并按拾取点新建实体。 */
  requestPlace: (kind: TwinPlaceableKind, folderId?: string) => void
  cancelPick: () => void
  onPickNode: (name: string) => void
  onPickPosition: (position: Vec3) => void
  /** 将多选节点追加至当前选中部件。 */
  onSelectNodes: (names: readonly string[]) => void
  captureCamera: (id: string) => void
  capturePartView: (id: string) => void
  savePartDetailView: (change: {
    partId: string
    view: TwinFocusView | null
  }) => void
  /** 按参考系测量相机到目标实体的距离；无法测量时返回 null。 */
  measureDistance: (ref: TwinDistanceRef) => number | null
}

/** 创建视口操作所需的外部依赖。 */
export interface TwinViewportDeps {
  config: () => TwinConfig | null
  actions: () => Pick<TwinEditorActions, 'patchConfig' | 'addAt'> | null
  selection: () => TwinSelection
}

/** 写回已有实体字段的待完成拾取请求。 */
interface PendingPatchPick {
  kind: TwinEntityKind
  id: string
  what: 'node' | 'position'
}

/** 按拾取位置新建实体的待完成拾取请求。 */
interface PendingPlacePick {
  what: 'position'
  place: TwinPlaceableKind
  folderId: string | undefined
}

/** 待完成的视口拾取请求联合类型。 */
type PendingPick = PendingPatchPick | PendingPlacePick

const PICK_SCALE = 1000 // 拾取坐标取整倍率

/**
 * 将拾取坐标按固定精度取整。
 * @param position 世界坐标
 */
function roundedPick(position: Vec3): Vec3 {
  /**
   * 将单个数值按取整倍率舍入并规范负零。
   * @param value 待取整坐标分量
   */
  const round = (value: number): number =>
    Math.round(value * PICK_SCALE) / PICK_SCALE || 0
  return [round(position[0]), round(position[1]), round(position[2])]
}

/**
 * 更新指定类别与 id 的实体字段。
 * @param deps 视口操作依赖
 * @param kind 实体集合类型
 * @param id 目标实体 id
 * @param patch 待合并字段
 */
function patchEntity(
  deps: TwinViewportDeps,
  kind: TwinEntityKind,
  id: string,
  patch: Record<string, unknown>,
): void {
  const act = deps.actions()
  const config = deps.config()
  if (act === null || config === null) return
  const list: readonly { id: string }[] = config[kind]
  if (!list.some((item) => item.id === id)) return
  act.patchConfig({
    [kind]: list.map((item) => (item.id === id ? { ...item, ...patch } : item)),
  })
}

/**
 * 读取指定实体绑定的模型节点列表。
 * @param deps 视口操作依赖
 * @param kind 实体集合类型
 * @param id 目标实体 id
 */
function nodesOf(
  deps: TwinViewportDeps,
  kind: TwinEntityKind,
  id: string,
): readonly string[] | null {
  const config = deps.config()
  if (config === null) return null
  if (kind === 'parts') {
    return config.parts.find((item) => item.id === id)?.nodes ?? null
  }
  return null
}

/**
 * 创建视口拾取与定点放置动作。
 * @param deps 视口操作依赖
 * @param pending 待完成拾取请求引用
 */
function createPicking(
  deps: TwinViewportDeps,
  pending: Ref<PendingPick | null>,
): Pick<
  TwinViewportOps,
  | 'requestPick'
  | 'requestPlace'
  | 'cancelPick'
  | 'onPickNode'
  | 'onPickPosition'
> {
  return {
    requestPick: (what) => {
      const current = deps.selection()
      if (!('id' in current)) return
      pending.value = { kind: current.kind, id: current.id, what }
    },
    requestPlace: (kind, folderId) => {
      pending.value = { what: 'position', place: kind, folderId }
    },
    cancelPick: () => {
      pending.value = null
    },
    onPickNode: (name) => {
      const target = pending.value
      if (target === null || 'place' in target) return
      const nodes = nodesOf(deps, target.kind, target.id)
      if (nodes === null) return
      pending.value = null
      patchEntity(deps, target.kind, target.id, {
        nodes: nodes.includes(name) ? [...nodes] : [...nodes, name],
      })
    },
    onPickPosition: (picked) => {
      const position = roundedPick(picked)
      const target = pending.value
      pending.value = null
      if (target === null) return
      if ('place' in target) {
        deps.actions()?.addAt(target.place, position, target.folderId)
        return
      }
      patchEntity(deps, target.kind, target.id, { position })
    },
  }
}

/**
 * 收敛采集到的相机位姿浮点尾数，保持坐标简洁可读。
 * @param pose 原始相机位姿
 */
function roundPose(pose: CameraPose): CameraPose {
  return {
    position: roundVec3(pose.position),
    target: roundVec3(pose.target),
    fov: Number.isFinite(pose.fov) ? Number(pose.fov.toFixed(1)) : pose.fov,
  }
}

/**
 * 创建机位快照与部件视角保存动作。
 * @param deps 视口操作依赖
 * @param viewportRef 视口组件实例引用
 */
function createCapture(
  deps: TwinViewportDeps,
  viewportRef: Ref<TwinViewportHandle | null>,
): Pick<
  TwinViewportOps,
  'captureCamera' | 'capturePartView' | 'savePartDetailView'
> {
  return {
    captureCamera: (id) => {
      const pose = viewportRef.value?.snapshot()
      if (pose !== undefined) patchEntity(deps, 'cameras', id, roundPose(pose))
    },
    capturePartView: (id) => {
      const pose = viewportRef.value?.snapshot()
      if (pose === undefined) return
      const part = deps.config()?.parts.find((item) => item.id === id)
      if (part === undefined) return
      patchEntity(deps, 'parts', id, {
        click: { ...part.click, view: roundPose(pose), viewSource: 'snapshot' },
      })
    },
    savePartDetailView: ({ partId, view }) => {
      const part = deps.config()?.parts.find((item) => item.id === partId)
      if (part === undefined) return
      patchEntity(deps, 'parts', partId, {
        detail: {
          ...part.detail,
          view: view === null ? null : roundPose(view),
        },
      })
    },
  }
}

/**
 * 创建孪生编辑器的视口操作集合。
 * @param deps 配置、动作集与当前选中
 */
export function createTwinViewportOps(deps: TwinViewportDeps): TwinViewportOps {
  const viewportRef = ref<TwinViewportHandle | null>(null)
  const pending = ref<PendingPick | null>(null)
  watch(
    () => {
      const current = deps.selection()
      return 'id' in current ? `${current.kind}:${current.id}` : current.kind
    },
    () => {
      const target = pending.value
      if (target !== null && !('place' in target)) pending.value = null
    },
  )

  return {
    ...createPicking(deps, pending),
    ...createCapture(deps, viewportRef),
    viewportRef,
    pickMode: computed(() => pending.value?.what ?? null),
    isPicking: computed(() => pending.value !== null),
    placementHint: computed(() => {
      const target = pending.value
      return target !== null && 'place' in target
        ? `点击模型表面或地面，设置新${TWIN_ENTITY_LABELS[target.place]}的位置`
        : undefined
    }),
    measureDistance: (ref) => viewportRef.value?.measureDistance(ref) ?? null,
    onSelectNodes: (names) => {
      const current = deps.selection()
      if (current.kind !== 'parts') return
      const nodes = nodesOf(deps, current.kind, current.id)
      if (nodes === null) return
      const next = [
        ...new Set([...nodes, ...names.filter((name) => name !== '')]),
      ]
      if (next.length === nodes.length) return
      patchEntity(deps, current.kind, current.id, { nodes: next })
    },
  }
}
