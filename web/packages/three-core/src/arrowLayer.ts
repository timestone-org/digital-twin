/** @fileoverview 场景立体箭头层，负责渲染方向指示箭头及其读数标签。 */
import type {
  TwinArrow,
  TwinArrowValue,
  TwinArrowValues,
} from '@dt/twin-config'
import { formatArrowText, formatValueText } from '@dt/twin-config'
import * as THREE from 'three'
import { CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js'

import { distanceResolver, type DistanceContext } from './distanceContext'
import { resolveVisibility } from './distanceRules'
import { resolveColorSpec } from './themeColor'

const NO_VALUE_TEXT = '—' // 无读数占位文本
const COLOR_FALLBACK = '#00cefc' // 箭头色缺失时的兜底色
const SHAFT_SEGMENTS = 8 // 箭杆分段数
const HEAD_SEGMENTS = 12 // 锥头分段数
const HEAD_RATIO = 0.3 // 锥头占总长度比例
const HEAD_WIDTH_RATIO = 2.2 // 锥头相对箭杆的粗细倍数
const SHAFT_RADIUS_RATIO = 0.004 // 箭杆基准半径相对模型对角线比例
const MIN_SHAFT_RADIUS = 0.01 // 箭杆最小半径
const MAX_SHAFT_RADIUS = 0.4 // 箭杆最大半径
const LENGTH_RATIO = 0.08 // 箭头基准长度相对模型对角线比例
const MIN_LENGTH = 0.1 // 箭头最小长度
const MAX_LENGTH = 20 // 箭头最大长度
const ARROW_RENDER_ORDER = 920 // 箭头渲染排序值
const ARROW_OPACITY = 0.95 // 箭头基准不透明度
const LOCAL_AXIS = new THREE.Vector3(0, 1, 0) // 箭头几何体默认本地朝向轴

/** 单个箭头的场景对象与标签集合。 */
interface ArrowEntry {
  arrow: TwinArrow
  /** 箭头共用材质。 */
  material: THREE.MeshBasicMaterial
  /** 箭头定向与缩放容器。 */
  pivot: THREE.Group
  shaft: THREE.Mesh
  head: THREE.Mesh
  label: CSS2DObject
  labelEl: HTMLElement
}

/**
 * 设置箭头标签的基础外观样式。
 * @param element 标签元素
 */
function styleLabel(element: HTMLElement): void {
  element.style.padding = '2px 8px'
  element.style.borderRadius = 'var(--radius-pill)'
  element.style.borderWidth = '1px'
  element.style.borderStyle = 'solid'
  element.style.borderColor = 'var(--border-default)'
  element.style.background = 'var(--surface-sunken)'
  element.style.color = 'var(--text-secondary)'
  element.style.fontSize = '11px'
  element.style.lineHeight = '16px'
  element.style.whiteSpace = 'nowrap'
  element.style.userSelect = 'none'
}

const STALE_TITLE = '数据可能过期' // 陈旧读数提示文案

/**
 * 计算箭头标签文本及其有效状态。
 * @param arrow 箭头配置
 * @param entry 箭头实时值
 */
function arrowReading(
  arrow: TwinArrow,
  entry: TwinArrowValue | undefined,
): { text: string; hasReading: boolean } {
  if (entry === undefined) {
    return {
      text: arrow.labelText === '' ? NO_VALUE_TEXT : arrow.labelText,
      hasReading: false,
    }
  }
  if (entry.state === 'pending' || entry.state === 'error') {
    return { text: NO_VALUE_TEXT, hasReading: false }
  }
  const raw = formatValueText(
    { prefix: '', unit: '', decimals: arrow.decimals },
    entry.value,
  )
  if (entry.state !== undefined) {
    if (raw === '') return { text: NO_VALUE_TEXT, hasReading: false }
    return { text: formatArrowText(arrow, entry.value), hasReading: true }
  }
  const text = formatArrowText(arrow, entry.value)
  return { text: text === '' ? NO_VALUE_TEXT : text, hasReading: raw !== '' }
}

/**
 * 根据实时值状态刷新箭头标签外观。
 * @param element 标签元素
 * @param entry 箭头实时值
 * @param hasReading 是否存在有效读数
 */
function applyLabelState(
  element: HTMLElement,
  entry: TwinArrowValue | undefined,
  hasReading: boolean,
): void {
  if (entry?.state === 'pending' || entry?.state === 'error') {
    delete element.dataset.stale
    element.dataset.slotState = entry.state
    element.style.borderStyle = 'dashed'
    element.style.borderColor =
      entry.state === 'error' ? 'var(--state-danger)' : 'var(--border-default)'
    element.style.color =
      entry.state === 'error'
        ? 'var(--state-danger-on-surface)'
        : 'var(--text-disabled)'
    element.title = entry.state === 'error' ? '读数获取失败' : '等待首帧'
    return
  }
  delete element.dataset.slotState
  if (hasReading && entry?.isStale === true) {
    element.dataset.stale = 'on'
    element.style.borderStyle = 'dashed'
    element.style.borderColor = 'var(--state-warning)'
    element.style.color = 'var(--state-warning-on-surface)'
    element.title = STALE_TITLE
    return
  }
  delete element.dataset.stale
  element.style.borderStyle = 'solid'
  element.style.borderColor = 'var(--border-default)'
  element.style.color = 'var(--text-secondary)'
  element.removeAttribute('title')
}

/**
 * 计算将默认朝向旋转至目标方向的四元数。
 * @param direction 目标方向向量
 */
function orientationOf(direction: THREE.Vector3): THREE.Quaternion {
  const target = direction.clone().normalize()
  const quaternion = new THREE.Quaternion()
  if (target.dot(LOCAL_AXIS) < -0.9999) {
    return quaternion.setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI)
  }
  return quaternion.setFromUnitVectors(LOCAL_AXIS, target)
}

/** 三维场景中的立体箭头层，负责创建、更新与销毁箭头及其标签。 */
export class ArrowLayer {
  readonly group = new THREE.Group()
  private readonly host: HTMLElement | null
  private entries: ArrowEntry[] = []
  private shaftGeometry: THREE.CylinderGeometry | null = null
  private headGeometry: THREE.ConeGeometry | null = null
  private baseLength = MIN_LENGTH
  private baseRadius = MIN_SHAFT_RADIUS

  /**
   * 初始化立体箭头层并绑定主题宿主元素。
   * @param host 宿主容器元素
   */
  constructor(host: HTMLElement | null) {
    this.host = host
    this.group.name = 'twin-arrows'
  }

  /**
   * 根据配置重建可见箭头。
   * @param arrows 箭头配置列表
   */
  build(arrows: readonly TwinArrow[]): void {
    this.clear()
    const shown = arrows.filter((arrow) => arrow.visibility.visible)
    if (shown.length === 0) return
    this.shaftGeometry = new THREE.CylinderGeometry(1, 1, 1, SHAFT_SEGMENTS)
    this.headGeometry = new THREE.ConeGeometry(1, 1, HEAD_SEGMENTS)
    for (const arrow of shown) this.entries.push(this.createEntry(arrow))
    this.applyScale()
  }

  /**
   * 刷新全部箭头的标签文本与状态样式。
   * @param values 箭头实时值映射
   */
  setValues(values: TwinArrowValues): void {
    for (const entry of this.entries) {
      const value = values[entry.arrow.id]
      const reading = arrowReading(entry.arrow, value)
      entry.labelEl.textContent = reading.text
      applyLabelState(entry.labelEl, value, reading.hasReading)
    }
  }

  /**
   * 按当前取景距离更新箭头显隐与不透明度。
   * @param context 当前帧相机与轨道中心上下文
   */
  applyDistance(context: DistanceContext): void {
    for (const entry of this.entries) {
      const state = resolveVisibility(
        entry.arrow.visibility,
        distanceResolver(context, entry.arrow.position, null),
      )
      entry.pivot.visible = state.visible
      entry.label.visible = state.visible
      entry.material.opacity = ARROW_OPACITY * state.opacity
      entry.labelEl.style.opacity = String(state.opacity)
    }
  }

  /**
   * 按模型体量调整箭头尺寸基准。
   * @param modelDiagonal 模型包围盒对角线长度
   */
  setWorldScale(modelDiagonal: number): void {
    const usable =
      Number.isFinite(modelDiagonal) && modelDiagonal > 0 ? modelDiagonal : 1
    this.baseLength = clamp(usable * LENGTH_RATIO, MIN_LENGTH, MAX_LENGTH)
    this.baseRadius = clamp(
      usable * SHAFT_RADIUS_RATIO,
      MIN_SHAFT_RADIUS,
      MAX_SHAFT_RADIUS,
    )
    this.applyScale()
  }

  /** 销毁箭头层并释放关联资源。 */
  dispose(): void {
    this.clear()
  }

  /**
   * 创建单个箭头对象及其标签。
   * @param arrow 箭头配置
   */
  private createEntry(arrow: TwinArrow): ArrowEntry {
    const color =
      resolveColorSpec(arrow.color, this.host) ??
      new THREE.Color(COLOR_FALLBACK)
    const material = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: ARROW_OPACITY,
      depthTest: false,
    })
    const shaft = new THREE.Mesh(this.shaftGeometry ?? undefined, material)
    const head = new THREE.Mesh(this.headGeometry ?? undefined, material)
    shaft.renderOrder = ARROW_RENDER_ORDER
    head.renderOrder = ARROW_RENDER_ORDER
    const pivot = new THREE.Group()
    pivot.position.set(...arrow.position)
    pivot.quaternion.copy(orientationOf(new THREE.Vector3(...arrow.direction)))
    pivot.add(shaft, head)

    const element = document.createElement('div')
    element.textContent =
      arrow.labelText === '' ? NO_VALUE_TEXT : arrow.labelText
    styleLabel(element)
    const label = new CSS2DObject(element)
    this.group.add(pivot, label)
    return { arrow, material, pivot, shaft, head, label, labelEl: element }
  }

  /** 按当前基准尺寸与各箭头倍率更新缩放和标签位置。 */
  private applyScale(): void {
    for (const entry of this.entries) {
      const length = this.baseLength * entry.arrow.length
      const radius = this.baseRadius * entry.arrow.width
      const headLength = length * HEAD_RATIO
      const shaftLength = length - headLength
      entry.shaft.scale.set(radius, shaftLength, radius)
      entry.shaft.position.set(0, shaftLength / 2, 0)
      entry.head.scale.set(
        radius * HEAD_WIDTH_RATIO,
        headLength,
        radius * HEAD_WIDTH_RATIO,
      )
      entry.head.position.set(0, shaftLength + headLength / 2, 0)
      entry.label.position.copy(entry.pivot.position)
      entry.label.position.addScaledVector(
        new THREE.Vector3(...entry.arrow.direction).normalize(),
        length * 1.1,
      )
    }
  }

  /** 清理全部箭头对象、标签元素及几何材质资源。 */
  private clear(): void {
    const materials = new Set<THREE.Material>()
    for (const entry of this.entries) {
      entry.label.element.remove()
      this.group.remove(entry.pivot, entry.label)
      if (entry.shaft.material instanceof THREE.Material) {
        materials.add(entry.shaft.material)
      }
    }
    for (const material of materials) material.dispose()
    this.shaftGeometry?.dispose()
    this.headGeometry?.dispose()
    this.shaftGeometry = null
    this.headGeometry = null
    this.entries = []
  }
}

/**
 * 将数值限制在给定闭区间内。
 * @param value 待限制数值
 * @param low 下界
 * @param high 上界
 */
function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value))
}
