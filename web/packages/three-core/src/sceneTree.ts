/** @fileoverview 模型只读层级结构树的构建与节点路径查找。 */
import * as THREE from 'three'

/** 模型层级树中的节点描述。 */
export interface SceneTreeNode {
  /** 路径式节点唯一标识。 */
  uid: string
  /** 节点名称。 */
  name: string
  /** 是否为可渲染网格节点。 */
  isMesh: boolean
  /** 当前节点及子树的三角面总数。 */
  triangles: number
  children: SceneTreeNode[]
}

/**
 * 判断对象是否为网格节点。
 * @param object 待检查的三维对象
 */
function isMesh(object: THREE.Object3D): object is THREE.Mesh {
  return object instanceof THREE.Mesh
}

/**
 * 统计网格对象的三角面数量。
 * @param mesh 目标网格对象
 */
function triangleCount(mesh: THREE.Mesh): number {
  const geometry = mesh.geometry
  const index = geometry.getIndex()
  if (index !== null) return Math.floor(index.count / 3)
  const position = geometry.getAttribute('position')
  return position === undefined ? 0 : Math.floor(position.count / 3)
}

/**
 * 构建单个对象对应的结构树节点。
 * @param object 当前三维对象
 * @param uid 当前节点的路径标识
 */
function walk(object: THREE.Object3D, uid: string): SceneTreeNode {
  const mesh = isMesh(object) ? object : null
  const children = object.children.map((child, index) =>
    walk(child, `${uid}/${index}`),
  )
  const own = mesh === null ? 0 : triangleCount(mesh)
  return {
    uid,
    name: object.name.trim(),
    isMesh: mesh !== null,
    triangles: children.reduce((sum, child) => sum + child.triangles, own),
    children,
  }
}

/**
 * 构建模型根节点之下的层级结构树。
 * @param root 模型根对象
 */
export function buildSceneTree(root: THREE.Object3D): SceneTreeNode[] {
  return root.children.map((child, index) => walk(child, String(index)))
}

/**
 * 根据路径标识查找对应的三维对象。
 * @param root 模型根对象
 * @param uid 路径式节点标识
 */
export function objectAtUid(
  root: THREE.Object3D,
  uid: string,
): THREE.Object3D | null {
  let node: THREE.Object3D | undefined = root
  for (const step of uid.split('/')) {
    const index = Number(step)
    if (!Number.isInteger(index)) return null
    node = node?.children[index]
    if (node === undefined) return null
  }
  return node
}
