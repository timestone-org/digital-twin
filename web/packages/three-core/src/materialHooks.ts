/** @fileoverview 网格材质所有权协调钩子，用于衔接部件材质层与主题透视层的材质替换与复原。 */
import type * as THREE from 'three'

/** 模型主题或透视控制器在材质变更前后接收的通知契约。 */
export interface ThemeMaterialHook {
  /**
   * 材质被替换前触发。
   * @param mesh 目标网格
   */
  beforeReplace(mesh: THREE.Mesh): void
  /**
   * 材质被替换后触发。
   * @param mesh 目标网格
   */
  afterReplace(mesh: THREE.Mesh): void
  /**
   * 部件材质外观应用后触发。
   * @param mesh 目标网格
   * @param hasColorOverride 是否存在颜色覆盖
   */
  afterStyleApply(mesh: THREE.Mesh, hasColorOverride: boolean): void
}

/** 部件材质层在主题或透视叠加层复原后接收的通知契约。 */
export interface PartMaterialHook {
  /** 叠加层撤销或释放后通知部件层刷新外观。 */
  onOverlayRestored(): void
}

/** 单个网格上挂载的材质协调钩子集合。 */
interface MeshHookBag {
  themes: Set<ThemeMaterialHook>
  parts: Set<PartMaterialHook>
}

const MESH_HOOKS_KEY = Symbol('dt-mesh-material-hooks') // 网格 userData 中存储协调钩子集合的键

/**
 * 校验未知值是否为有效的网格钩子集合。
 * @param value 待校验的值
 */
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

/**
 * 读取网格上已注册的钩子集合。
 * @param mesh 目标网格
 */
function readBag(mesh: THREE.Mesh): MeshHookBag | null {
  const value: unknown = Reflect.get(mesh.userData, MESH_HOOKS_KEY)
  return isMeshHookBag(value) ? value : null
}

/**
 * 获取或创建网格上的钩子集合。
 * @param mesh 目标网格
 */
function ensureBag(mesh: THREE.Mesh): MeshHookBag {
  const existing = readBag(mesh)
  if (existing !== null) return existing
  const bag: MeshHookBag = { themes: new Set(), parts: new Set() }
  Reflect.set(mesh.userData, MESH_HOOKS_KEY, bag)
  return bag
}

/**
 * 在钩子集合为空时移除其在网格上的挂载项。
 * @param mesh 目标网格
 * @param bag 对应的钩子集合
 */
function cleanupBag(mesh: THREE.Mesh, bag: MeshHookBag): void {
  if (bag.themes.size > 0 || bag.parts.size > 0) return
  Reflect.deleteProperty(mesh.userData, MESH_HOOKS_KEY)
}

/**
 * 注册网格的主题材质协调钩子。
 * @param mesh 目标网格
 * @param hook 主题材质钩子
 */
export function registerThemeHook(
  mesh: THREE.Mesh,
  hook: ThemeMaterialHook,
): void {
  ensureBag(mesh).themes.add(hook)
}

/**
 * 注销网格的主题材质协调钩子。
 * @param mesh 目标网格
 * @param hook 主题材质钩子
 */
export function unregisterThemeHook(
  mesh: THREE.Mesh,
  hook: ThemeMaterialHook,
): void {
  const bag = readBag(mesh)
  if (bag === null) return
  bag.themes.delete(hook)
  cleanupBag(mesh, bag)
}

/**
 * 注册网格的部件材质重涂钩子。
 * @param mesh 目标网格
 * @param hook 部件材质钩子
 */
export function registerPartHook(
  mesh: THREE.Mesh,
  hook: PartMaterialHook,
): void {
  ensureBag(mesh).parts.add(hook)
}

/**
 * 注销网格的部件材质重涂钩子。
 * @param mesh 目标网格
 * @param hook 部件材质钩子
 */
export function unregisterPartHook(
  mesh: THREE.Mesh,
  hook: PartMaterialHook,
): void {
  const bag = readBag(mesh)
  if (bag === null) return
  bag.parts.delete(hook)
  cleanupBag(mesh, bag)
}

/**
 * 通知主题层网格材质即将被替换。
 * @param mesh 目标网格
 */
export function notifyBeforeMaterialReplace(mesh: THREE.Mesh): void {
  const bag = readBag(mesh)
  if (bag === null) return
  for (const hook of [...bag.themes]) hook.beforeReplace(mesh)
}

/**
 * 通知主题层网格材质已完成替换。
 * @param mesh 目标网格
 */
export function notifyAfterMaterialReplace(mesh: THREE.Mesh): void {
  const bag = readBag(mesh)
  if (bag === null) return
  for (const hook of [...bag.themes]) hook.afterReplace(mesh)
}

/**
 * 通知主题层部件材质外观已应用。
 * @param mesh 目标网格
 * @param hasColorOverride 是否存在颜色覆盖
 */
export function notifyAfterMaterialStyleApply(
  mesh: THREE.Mesh,
  hasColorOverride: boolean,
): void {
  const bag = readBag(mesh)
  if (bag === null) return
  for (const hook of [...bag.themes])
    hook.afterStyleApply(mesh, hasColorOverride)
}

/**
 * 通知部件层叠加样式已复原。
 * @param mesh 目标网格
 */
export function notifyPartOverlayRestored(mesh: THREE.Mesh): void {
  const bag = readBag(mesh)
  if (bag === null) return
  for (const hook of [...bag.parts]) hook.onOverlayRestored()
}
