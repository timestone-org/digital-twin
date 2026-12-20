/** @fileoverview 运行态场景结构树状态管理，支持节点展开、临时显隐切换与镜头定位。 */
import { computed, ref, type ComputedRef, type Ref } from 'vue'

import { buildSceneTree, objectAtUid, type SceneTreeNode } from './sceneTree'
import type { SceneCore } from './sceneCore'
import * as THREE from 'three'

/** 场景结构树初始化选项。 */
export interface StructureTreeOptions {
  core: () => SceneCore | null
  /** 判定结构树当前是否启用。 */
  enabled: () => boolean
  /** 节点定位聚焦回调。 */
  focusBox: (core: SceneCore, box: THREE.Box3) => void
  /** 隐藏对象集合变更回调。 */
  onHiddenChange?: (objects: ReadonlySet<THREE.Object3D>) => void
}

/** 场景结构树状态与操作接口。 */
export interface StructureTree {
  nodes: ComputedRef<readonly SceneTreeNode[]>
  /** 当前展开的节点 UID 集合。 */
  expanded: Ref<ReadonlySet<string>>
  /** 当前会话隐藏的节点 UID 集合。 */
  hidden: Ref<ReadonlySet<string>>
  toggleExpand: (uid: string) => void
  /** 切换指定节点的可见状态。 */
  toggleVisible: (uid: string) => void
  /** 定位镜头到指定节点包围盒。 */
  locate: (uid: string) => void
  /** 重建结构树并重置展开与临时隐藏状态。 */
  rebuild: () => void
}

/**
 * 返回切换目标元素存在状态后的新集合。
 * @param set 原始集合
 * @param uid 待切换的节点 UID
 */
function toggled(set: ReadonlySet<string>, uid: string): Set<string> {
  const next = new Set(set)
  if (!next.delete(uid)) next.add(uid)
  return next
}

/**
 * 恢复指定隐藏节点集合的可见性。
 * @param core 场景核心实例
 * @param hidden 已隐藏的节点 UID 集合
 */
function restoreHidden(
  core: SceneCore | null,
  hidden: ReadonlySet<string>,
): void {
  if (core === null) return
  for (const uid of hidden) {
    const object = objectAtUid(core.modelRoot, uid)
    if (object !== null) object.visible = true
  }
}

/**
 * 创建运行态结构树状态控制器。
 * @param options 场景核心、开关与回调依赖
 */
export function useStructureTree(options: StructureTreeOptions): StructureTree {
  const version = ref(0)
  const expanded = ref<ReadonlySet<string>>(new Set())
  const hidden = ref<ReadonlySet<string>>(new Set())

  /**
   * 更新隐藏节点记录并通知外部消费者。
   * @param next 新的隐藏节点 UID 集合
   */
  function setHidden(next: ReadonlySet<string>): void {
    hidden.value = next
    const root = options.core()?.modelRoot
    const objects = new Set<THREE.Object3D>()
    for (const uid of next) {
      const object = root === undefined ? null : objectAtUid(root, uid)
      if (object !== null) objects.add(object)
    }
    options.onHiddenChange?.(objects)
  }

  const nodes = computed<readonly SceneTreeNode[]>(() => {
    void version.value
    const core = options.core()
    if (!options.enabled() || core === null) return []
    return buildSceneTree(core.modelRoot)
  })

  return {
    nodes,
    expanded,
    hidden,
    toggleExpand: (uid) => {
      expanded.value = toggled(expanded.value, uid)
    },

    toggleVisible: (uid) => {
      const core = options.core()
      const object = core === null ? null : objectAtUid(core.modelRoot, uid)
      if (object === null) return
      const next = toggled(hidden.value, uid)
      object.visible = !next.has(uid)
      setHidden(next)
    },

    locate: (uid) => {
      const core = options.core()
      const object = core === null ? null : objectAtUid(core.modelRoot, uid)
      if (core === null || object === null) return
      const box = new THREE.Box3().setFromObject(object)
      if (!box.isEmpty()) options.focusBox(core, box)
    },
    rebuild: () => {
      restoreHidden(options.core(), hidden.value)
      setHidden(new Set())
      expanded.value = new Set()
      version.value += 1
    },
  }
}
