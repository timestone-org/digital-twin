/** @fileoverview 模型节点索引与部件查找工具，提供节点映射、网格筛选、显隐应用与缺失节点检测。 */
import type { TwinPart } from '@dt/twin-config'
import * as THREE from 'three'

/** 模型命名节点索引结构。 */
export interface NodeIndex {
  /** 模型内去重并按字典序排列的命名节点列表。 */
  readonly namedNodes: readonly string[]
  /** 节点名称到同名对象列表的映射。 */
  readonly byName: ReadonlyMap<string, readonly THREE.Object3D[]>
  /** 建索引时记录的各命名对象初始显隐状态。 */
  readonly initialVisible: ReadonlyMap<THREE.Object3D, boolean>
}

// 模型未加载时的空节点索引
export const EMPTY_NODE_INDEX: NodeIndex = Object.freeze({
  namedNodes: Object.freeze([]),
  byName: new Map<string, readonly THREE.Object3D[]>(),
  initialVisible: new Map<THREE.Object3D, boolean>(),
})

/**
 * 遍历模型根对象并构建节点名称索引。
 * @param root 模型根对象
 */
export function buildNodeIndex(root: THREE.Object3D): NodeIndex {
  const byName = new Map<string, THREE.Object3D[]>()
  const initialVisible = new Map<THREE.Object3D, boolean>()
  root.traverse((object) => {
    const name = object.name.trim()
    if (name === '') return
    const bucket = byName.get(name)
    if (bucket === undefined) byName.set(name, [object])
    else bucket.push(object)
    initialVisible.set(object, object.visible)
  })
  return { namedNodes: [...byName.keys()].sort(), byName, initialVisible }
}

/**
 * 根据节点名称列表收集全部匹配的场景对象。
 * @param index 节点索引
 * @param names 目标节点名称列表
 */
export function objectsOfNames(
  index: NodeIndex,
  names: readonly string[],
): THREE.Object3D[] {
  const found: THREE.Object3D[] = []
  for (const name of names) {
    for (const object of index.byName.get(name) ?? []) found.push(object)
  }
  return found
}

/**
 * 判断场景对象是否为网格实例。
 * @param object 待判断的场景对象
 */
function isMesh(object: THREE.Object3D): object is THREE.Mesh {
  return object instanceof THREE.Mesh
}

/**
 * 收集指定节点名称对应子树中的全部去重网格。
 * @param index 节点索引
 * @param names 目标节点名称列表
 */
export function meshesOfNames(
  index: NodeIndex,
  names: readonly string[],
): THREE.Mesh[] {
  const seen = new Set<THREE.Mesh>()
  for (const object of objectsOfNames(index, names)) {
    object.traverse((child) => {
      if (isMesh(child)) seen.add(child)
    })
  }
  return [...seen]
}

/**
 * 按部件配置同步模型节点的显隐状态。
 * @param index 节点索引
 * @param parts 归一化后的部件配置列表
 */
export function applyPartVisibility(
  index: NodeIndex,
  parts: readonly TwinPart[],
): void {
  for (const [object, visible] of index.initialVisible) {
    object.visible = visible
  }
  for (const part of parts) {
    for (const object of objectsOfNames(index, part.nodes)) {
      object.visible = part.visibility.visible
    }
  }
}

/**
 * 查找部件配置中引用但模型节点索引内不存在的名称列表。
 * @param index 节点索引
 * @param parts 归一化后的部件配置列表
 */
export function unmatchedNodeNames(
  index: NodeIndex,
  parts: readonly TwinPart[],
): string[] {
  const missing = new Set<string>()
  for (const part of parts) {
    for (const name of part.nodes) {
      if (!index.byName.has(name)) missing.add(name)
    }
  }
  return [...missing].sort()
}
