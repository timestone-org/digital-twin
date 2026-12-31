/** @fileoverview 卡片合成前景收集器，保持无深度测试对象显示在信息牌之上。 */
import * as THREE from 'three'

/**
 * 判断对象是否属于需置于信息牌之前的前景对象。
 * @param object 待判断的场景对象
 */
function foreground(object: THREE.Object3D): boolean {
  const material: unknown = 'material' in object ? object.material : null
  const materials: unknown[] = Array.isArray(material) ? material : [material]
  return (
    materials.length > 0 &&
    materials.every(
      (item) =>
        item instanceof THREE.Material &&
        item.visible &&
        !item.depthTest &&
        item.opacity > 0,
    )
  )
}

/** 管理需叠加在信息牌之上的前景对象副本。 */
export class PanelForeground {
  readonly scene = new THREE.Scene()
  private copies = new Map<THREE.Object3D, THREE.Object3D>()
  private sources: THREE.Object3D[] = []
  private hidden = false

  /**
   * 收集场景中需要置于信息牌之上的前景对象。
   * @param root 场景根节点
   * @param modelRoot 可选的排除模型根节点
   */
  collect(root: THREE.Object3D, modelRoot: THREE.Object3D | undefined): void {
    const sources: THREE.Object3D[] = []
    /**
     * 收集场景中位于前景的可见对象。
     * @param object 当前遍历的场景节点
     */
    const visit = (object: THREE.Object3D): void => {
      if (object === modelRoot || !object.visible) return
      if (foreground(object)) sources.push(object)
      for (const child of object.children) visit(child)
    }
    visit(root)
    this.sources = sources
    const active = new Set(sources)
    for (const [source, copy] of this.copies) {
      if (active.has(source)) continue
      copy.removeFromParent()
      this.copies.delete(source)
    }
    for (const source of sources) {
      if (this.copies.has(source)) continue
      const copy =
        source instanceof THREE.Box3Helper
          ? new THREE.LineSegments(source.geometry, source.material)
          : source.clone(false)
      copy.matrixAutoUpdate = false
      this.copies.set(source, copy)
      this.scene.add(copy)
    }
  }

  /** 临时隐藏已收集的原始前景对象。 */
  hide(): void {
    this.hidden = true
    for (const source of this.sources) source.visible = false
  }
  /** 恢复已隐藏的原始前景对象可见性。 */
  restore(): void {
    if (!this.hidden) return
    this.hidden = false
    for (const source of this.sources) source.visible = true
  }

  /** 将前景对象副本的变换与属性同步为原对象当前状态。 */
  sync(): boolean {
    for (const [source, copy] of this.copies) {
      copy.matrix.copy(source.matrixWorld)
      if ('material' in source && 'material' in copy)
        copy.material = source.material
      if ('geometry' in source && 'geometry' in copy)
        copy.geometry = source.geometry
      copy.layers.mask = source.layers.mask
      copy.renderOrder = source.renderOrder
    }
    return this.copies.size > 0
  }

  /** 恢复原始对象并清空前景副本集合。 */
  dispose(): void {
    this.restore()
    this.sources = []
    this.copies.clear()
    this.scene.clear()
  }
}
