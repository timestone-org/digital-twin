/** @fileoverview 配置预览时的临时模型隔离与显隐恢复。 */
import * as THREE from 'three'
import { objectsOfNames, type NodeIndex } from './nodeIndex'
/** 管理预览期间的临时对象隔离状态。 */
export class PreviewIsolation {
  private readonly previous = new Map<THREE.Object3D, boolean>()
  /** 恢复隔离前记录的节点显隐状态。 */
  restore(): void {
    for (const [object, visible] of this.previous) object.visible = visible
    this.previous.clear()
  }
  /**
   * 仅保留指定节点及其子树和祖先链可见，并计算目标包围盒。
   * @param root 模型根节点
   * @param index 节点名称索引
   * @param names 需要保留显示的目标节点名称列表
   */
  apply(
    root: THREE.Object3D,
    index: NodeIndex,
    names: readonly string[],
  ): THREE.Box3 | null {
    this.restore()
    const targets = objectsOfNames(index, names)
    const kept = new Set<THREE.Object3D>()
    const box = new THREE.Box3()
    for (const target of targets) {
      target.traverse((object) => kept.add(object))
      box.expandByObject(target)
      let ancestor = target.parent
      while (ancestor !== null) {
        kept.add(ancestor)
        ancestor = ancestor.parent
      }
    }
    root.traverse((object) => {
      this.previous.set(object, object.visible)
      object.visible = kept.has(object)
    })
    return box.isEmpty() ? null : box
  }
}
