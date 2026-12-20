/** @fileoverview 配置预览的聚焦、详情查看与漫游动作执行。 */
import {
  partFocusView,
  type TwinCamera,
  type TwinConfig,
  type TwinPart,
} from '@dt/twin-config'
import { resolveClickGate } from './distanceRules'
import { distanceContextOf, distanceResolver } from './distanceContext'
import type { SceneCore } from './sceneCore'
import type { PartsLayer } from './partsLayer'
import type { RoamTourController } from './useRoamTour'
import * as THREE from 'three'
import { entityPickPoints, type TwinSceneSelection } from './pickTargets'
/** 预览动作指令。 */
export interface TwinPreviewAction {
  sequence: number
  partId: string
  kind:
    | 'detail'
    | 'detail-edit'
    | 'near'
    | 'far'
    | 'click'
    | 'roam-play'
    | 'roam-stop'
}
// 详情类预览动作的反馈文案
const DETAIL_PREVIEW_MESSAGES = Object.freeze({
  detail: '已打开完整详情',
  'detail-edit': '已打开部件视角编辑',
})

/**
 * 判断预览动作是否为打开详情类动作。
 * @param kind 预览动作类型
 */
function isDetailPreview(
  kind: TwinPreviewAction['kind'],
): kind is keyof typeof DETAIL_PREVIEW_MESSAGES {
  return kind === 'detail' || kind === 'detail-edit'
}
/**
 * 计算预览目标对象在世界空间中的包围盒。
 * @param config 孪生配置
 * @param target 当前选中的场景目标
 * @param span 场景参照跨度
 */
export function previewTargetBox(
  config: TwinConfig,
  target: TwinSceneSelection | null | undefined,
  span: number,
): THREE.Box3 | null {
  if (target === null || target === undefined || !('id' in target)) return null
  if (target.kind === 'flows') {
    const flow = config.flows.find((item) => item.id === target.id)
    const points = config.anchors
      .filter((anchor) => flow?.pathAnchors.includes(anchor.id))
      .map((anchor) => new THREE.Vector3(...anchor.position))
    return points.length < 2
      ? null
      : new THREE.Box3()
          .setFromPoints(points)
          .expandByScalar(Math.max(1, span * 0.01))
  }
  const point = entityPickPoints(config).find(
    (item) => item.kind === target.kind && item.id === target.id,
  )
  if (point === undefined) return null
  const size = Math.max(1, span * 0.05)
  return new THREE.Box3().setFromCenterAndSize(
    new THREE.Vector3(...point.position),
    new THREE.Vector3(size, size, size),
  )
}

/** 执行预览动作所需的场景能力与回调依赖。 */
export interface PreviewActionDeps {
  config: TwinConfig
  core: SceneCore | null
  parts: PartsLayer | null
  ready: boolean
  near: (part: TwinPart) => void
  far: (part: TwinPart, box: THREE.Box3 | null) => void
  detail: (part: TwinPart) => void
  roam: RoamTourController
  result: (message: string) => void
}
/**
 * 按动作指令分派并执行预览操作。
 * @param action 预览动作指令
 * @param deps 场景与回调依赖
 */
export function executePreviewAction(
  action: TwinPreviewAction | null | undefined,
  deps: PreviewActionDeps,
): void {
  if (action == null) return
  if (action.kind === 'roam-play' || action.kind === 'roam-stop') {
    runRoamPreview(action.kind, deps)
    return
  }
  const part = deps.config.parts.find((item) => item.id === action.partId)
  if (
    !deps.ready ||
    deps.core === null ||
    deps.parts === null ||
    part === undefined
  ) {
    deps.result('模型尚未就绪或部件已不存在')
    return
  }
  if (isDetailPreview(action.kind)) {
    deps.detail(part)
    deps.result(DETAIL_PREVIEW_MESSAGES[action.kind])
    return
  }
  if (action.kind === 'click') {
    testCurrentDistance(part, deps.core, deps.parts, deps)
    return
  }
  runPartAction(part, action.kind, deps)
}
/**
 * 执行部件的近距或远距动作并反馈执行结果。
 * @param part 目标部件配置
 * @param kind 触发的距离档位
 * @param deps 场景与回调依赖
 */
function runPartAction(
  part: TwinPart,
  kind: 'near' | 'far',
  deps: PreviewActionDeps,
): void {
  if (kind === 'near') deps.near(part)
  else deps.far(part, deps.parts?.boxOf(part.id) ?? null)
  const label = kind === 'near' ? '近距动作' : '远距动作'
  const message = `${label}：${partActionMessage(part, kind, deps.config.cameras)}`
  deps.result(
    kind === 'far' && part.clickDistance.farThreshold === null
      ? `${message}；未配置远近分界，运行时无法进入远距动作`
      : message,
  )
}

/**
 * 生成部件点击动作对应的中文反馈文案。
 * @param part 目标部件配置
 * @param kind 触发的距离档位
 * @param cameras 预设机位列表
 */
function partActionMessage(
  part: TwinPart,
  kind: 'near' | 'far',
  cameras: readonly TwinCamera[],
): string {
  const action = part.click[kind]
  if (action === 'view')
    return partFocusView(part, cameras) !== null ? '飞到指定取景' : '框选部件'
  if (action === 'detail') return '打开部件详情'
  if (action === 'approach') return '框选部件'
  return kind === 'near' ? '发出联动事件（预览不会触发其他模块）' : '不响应'
}

/**
 * 按当前视距判定点击门控并执行对应的部件动作。
 * @param part 目标部件配置
 * @param core 场景核心
 * @param parts 部件图层
 * @param deps 场景与回调依赖
 */
function testCurrentDistance(
  part: TwinPart,
  core: SceneCore,
  parts: PartsLayer,
  deps: PreviewActionDeps,
): void {
  const center = parts.centerOf(part.id)
  const gate = resolveClickGate(
    part.clickDistance,
    distanceResolver(distanceContextOf(core), center, center),
  )
  if (gate === 'block') {
    deps.result('当前视距被点击距离限制拦截')
    return
  }
  runPartAction(part, gate === 'approach' ? 'far' : 'near', deps)
}

/**
 * 执行漫游播放或停止预览动作。
 * @param kind 漫游预览指令类型
 * @param deps 场景与回调依赖
 */
function runRoamPreview(
  kind: 'roam-play' | 'roam-stop',
  deps: PreviewActionDeps,
): void {
  if (kind === 'roam-stop') {
    deps.roam.pause()
    return
  }
  if (!deps.ready) {
    deps.result('模型加载完成后开始漫游预览')
    return
  }
  if (!deps.roam.playing.value) deps.roam.toggle()
}
