/**
 * @fileoverview 网格材质所有权协调钩子：存放在各网格自身的 `userData` 上（零模块级可变状态），
 * 让 `PartMaterials` 与 `ModelThemeController` 在替换或复原 `mesh.material` 前后有序衔接。
 */
import type * as THREE from 'three'

/** 模型主题/透视控制器在网格材质替换前后接收的通知。 */
export interface ThemeMaterialHook {
  beforeReplace(mesh: THREE.Mesh): void
  afterReplace(mesh: THREE.Mesh): void
  afterStyleApply(mesh: THREE.Mesh, hasColorOverride: boolean): void
}

/** 部件材质层在主题/透视撤销或释放后接收的重涂通知。 */
export interface PartMaterialHook {
  onOverlayRestored(): void
}

interface MeshHookBag {
  themes: Set<ThemeMaterialHook>
  parts: Set<PartMaterialHook>
}

const MESH_HOOKS_KEY = Symbol('dt-mesh-material-hooks')

function isMeshHookBag(value: unknown): value is MeshHookBag {
  return (
    typeof value === 'object' &&
    value !== null &&
    'themes' in value &&
    value.themes instanceof Set &&
    'parts' in value &&
    value.parts instanceof Set
  )
}

function readBag(mesh: THREE.Mesh): MeshHookBag | null {
  const value: unknown = Reflect.get(mesh.userData, MESH_HOOKS_KEY)
  return isMeshHookBag(value) ? value : null
}

function ensureBag(mesh: THREE.Mesh): MeshHookBag {
  const existing = readBag(mesh)
  if (existing !== null) return existing
  const bag: MeshHookBag = { themes: new Set(), parts: new Set() }
  Reflect.set(mesh.userData, MESH_HOOKS_KEY, bag)
  return bag
}

function cleanupBag(mesh: THREE.Mesh, bag: MeshHookBag): void {
  if (bag.themes.size > 0 || bag.parts.size > 0) return
  Reflect.deleteProperty(mesh.userData, MESH_HOOKS_KEY)
}

/** 注册网格上的主题/透视材质协调钩子。 */
export function registerThemeHook(
  mesh: THREE.Mesh,
  hook: ThemeMaterialHook,
): void {
  ensureBag(mesh).themes.add(hook)
}

/** 注销网格上的主题/透视材质协调钩子。 */
export function unregisterThemeHook(
  mesh: THREE.Mesh,
  hook: ThemeMaterialHook,
): void {
  const bag = readBag(mesh)
  if (bag === null) return
  bag.themes.delete(hook)
  cleanupBag(mesh, bag)
}

/** 注册网格上的部件材质重涂钩子。 */
export function registerPartHook(
  mesh: THREE.Mesh,
  hook: PartMaterialHook,
): void {
  ensureBag(mesh).parts.add(hook)
}

/** 注销网格上的部件材质重涂钩子。 */
export function unregisterPartHook(
  mesh: THREE.Mesh,
  hook: PartMaterialHook,
): void {
  const bag = readBag(mesh)
  if (bag === null) return
  bag.parts.delete(hook)
  cleanupBag(mesh, bag)
}

/** 替换 `mesh.material` 前通知主题/透视层还原原始属性并摘除旧引用。 */
export function notifyBeforeMaterialReplace(mesh: THREE.Mesh): void {
  const bag = readBag(mesh)
  if (bag === null) return
  for (const hook of [...bag.themes]) hook.beforeReplace(mesh)
}

/** 替换 `mesh.material` 后通知主题/透视层重新索引新材质并补涂激活态。 */
export function notifyAfterMaterialReplace(mesh: THREE.Mesh): void {
  const bag = readBag(mesh)
  if (bag === null) return
  for (const hook of [...bag.themes]) hook.afterReplace(mesh)
}

/** 部件外观写入后通知主题/透视层保留拉丝纹理、主题基色与 X-Ray 透视。 */
export function notifyAfterMaterialStyleApply(
  mesh: THREE.Mesh,
  hasColorOverride: boolean,
): void {
  const bag = readBag(mesh)
  if (bag === null) return
  for (const hook of [...bag.themes])
    hook.afterStyleApply(mesh, hasColorOverride)
}

/** 主题/透视退出或卸载后通知部件层从干净基线重涂当前外观。 */
export function notifyPartOverlayRestored(mesh: THREE.Mesh): void {
  const bag = readBag(mesh)
  if (bag === null) return
  for (const hook of [...bag.parts]) hook.onOverlayRestored()
}
