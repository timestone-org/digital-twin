/** @fileoverview 场景锚点层，负责在三维空间渲染锚点标记及其读数标签。 */
import type {
  TwinAnchor,
  TwinAnchorValue,
  TwinAnchorValues,
} from '@dt/twin-config'
import {
  formatAnchorText,
  formatValueText,
  sameTwinValue,
} from '@dt/twin-config'
import * as THREE from 'three'
import { CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js'

import { distanceResolver, type DistanceContext } from './distanceContext'
import { resolveVisibility } from './distanceRules'
import { ACCENT_COLOR_TOKEN, resolveColorSpec } from './themeColor'

const NO_VALUE_TEXT = '—' // 无读数占位文本
const ACCENT_FALLBACK = '#00cefc' // 主题色缺失时的兜底色
const DOT_SEGMENTS_H = 12 // 锚点球体水平分段数
const DOT_SEGMENTS_V = 8 // 锚点球体垂直分段数
const DOT_RADIUS_RATIO = 0.006 // 球体半径相对模型对角线的比例
const MIN_DOT_RADIUS = 0.02 // 球体最小半径
const MAX_DOT_RADIUS = 0.6 // 球体最大半径
const LABEL_LIFT = 2.2 // 标签相对球体半径的上抬倍数
const ANCHOR_RENDER_ORDER = 920 // 锚点渲染排序值
const DOT_OPACITY = 0.95 // 锚点球体基准不透明度
const DETAIL_BUTTON_TITLE = '打开部件详情' // 详情入口按钮默认提示
const STALE_HINT = '数据可能过期' // 陈旧读数提示文案

/** 单个锚点的场景对象与标签状态集合。 */
interface AnchorEntry {
  anchor: TwinAnchor
  dot: THREE.Mesh
  /** 球体材质。 */
  material: THREE.MeshBasicMaterial
  label: CSS2DObject
  valueEl: HTMLElement
  badge: HTMLElement
  hasDetail: boolean
}

/**
 * 设置锚点标签的基础外观样式。
 * @param element 标签容器元素
 * @param valueEl 读数文本元素
 */
function styleLabel(element: HTMLElement, valueEl: HTMLElement): void {
  element.style.display = 'flex'
  element.style.alignItems = 'baseline'
  element.style.gap = '4px'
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
  valueEl.style.color = 'var(--accent-primary)'
  valueEl.style.fontWeight = '700'
  valueEl.style.fontVariantNumeric = 'tabular-nums'
}

/**
 * 计算锚点读数文本及其有效状态。
 * @param anchor 锚点配置
 * @param entry 锚点实时值
 */
function anchorReading(
  anchor: TwinAnchor,
  entry: TwinAnchorValue | undefined,
): { text: string; hasReading: boolean } {
  if (
    entry === undefined ||
    entry.state === 'pending' ||
    entry.state === 'error'
  ) {
    return { text: NO_VALUE_TEXT, hasReading: false }
  }
  const raw = formatValueText(
    { prefix: '', unit: '', decimals: anchor.decimals },
    entry.value,
  )
  if (raw === '') return { text: NO_VALUE_TEXT, hasReading: false }
  const text = formatAnchorText({ ...anchor, label: '' }, entry.value)
  return text === ''
    ? { text: NO_VALUE_TEXT, hasReading: false }
    : { text, hasReading: true }
}

/**
 * 将标签样式更新为等待或错误状态。
 * @param entry 锚点条目
 * @param state 不可用状态
 */
function applyUnavailableBadge(
  entry: AnchorEntry,
  state: 'pending' | 'error',
): void {
  const isError = state === 'error'
  delete entry.badge.dataset.stale
  entry.badge.dataset.slotState = state
  entry.badge.style.borderStyle = 'dashed'
  entry.badge.style.setProperty(
    '--twin-anchor-accent',
    isError ? 'var(--state-danger-on-surface)' : 'var(--text-disabled)',
  )
  if (entry.hasDetail) {
    entry.badge.title = DETAIL_BUTTON_TITLE
    return
  }
  entry.badge.style.borderColor = isError
    ? 'var(--state-danger)'
    : 'var(--border-default)'
  entry.badge.title = isError ? '读数获取失败' : '等待首帧'
}

/**
 * 将标签样式更新为数据陈旧状态。
 * @param entry 锚点条目
 * @param alert 是否处于告警态
 */
function applyStaleBadge(entry: AnchorEntry, alert: boolean): void {
  delete entry.badge.dataset.slotState
  entry.badge.dataset.stale = 'on'
  entry.badge.style.borderStyle = 'dashed'
  entry.badge.style.setProperty(
    '--twin-anchor-accent',
    alert ? 'var(--state-danger)' : 'var(--state-warning-on-surface)',
  )
  if (entry.hasDetail) {
    entry.badge.title = `${DETAIL_BUTTON_TITLE}（${STALE_HINT}）`
    return
  }
  entry.badge.style.borderColor = alert
    ? 'var(--state-danger)'
    : 'var(--state-warning)'
  entry.badge.title = STALE_HINT
}

/**
 * 将标签样式更新为正常最新状态。
 * @param entry 锚点条目
 * @param alert 是否处于告警态
 */
function applyFreshBadge(entry: AnchorEntry, alert: boolean): void {
  delete entry.badge.dataset.slotState
  delete entry.badge.dataset.stale
  entry.badge.style.borderStyle = 'solid'
  if (alert) {
    entry.badge.style.setProperty('--twin-anchor-accent', 'var(--state-danger)')
  } else {
    entry.badge.style.removeProperty('--twin-anchor-accent')
  }
  if (entry.hasDetail) {
    entry.badge.title = DETAIL_BUTTON_TITLE
    return
  }
  entry.badge.style.borderColor = 'var(--border-default)'
  entry.badge.removeAttribute('title')
}

/**
 * 根据实时值状态刷新锚点标签外观。
 * @param entry 锚点条目
 * @param value 锚点实时值
 * @param hasReading 是否存在有效读数
 */
function applyBadgeState(
  entry: AnchorEntry,
  value: TwinAnchorValue | undefined,
  hasReading: boolean,
): void {
  if (value?.state === 'pending' || value?.state === 'error') {
    delete entry.badge.dataset.alert
    applyUnavailableBadge(entry, value.state)
    return
  }
  const alert =
    entry.anchor.alertValue !== undefined &&
    entry.anchor.alertValue !== '' &&
    sameTwinValue(entry.anchor.alertValue, value?.value)
  if (alert) entry.badge.dataset.alert = 'true'
  else delete entry.badge.dataset.alert
  if (hasReading && value?.isStale === true) {
    applyStaleBadge(entry, alert)
    return
  }
  applyFreshBadge(entry, alert)
}

/**
 * 将锚点标签配置为可点击的详情入口按钮。
 * @param button 按钮元素
 * @param open 打开详情回调
 */
function styleDetailButton(button: HTMLButtonElement, open: () => void): void {
  button.type = 'button'
  button.title = DETAIL_BUTTON_TITLE
  Object.assign(button.style, {
    pointerEvents: 'auto',
    cursor: 'pointer',
    fontSize: '15px',
    lineHeight: '20px',
    gap: '7px',
    padding: '4px 11px',
    background: 'var(--surface-overlay)',
    color: 'var(--text-title)',
    borderColor: 'var(--twin-anchor-accent, var(--border-hover))',
    boxShadow: '0 2px 10px var(--surface-sunken)',
  })
  button.onclick = (event) => {
    event.stopPropagation()
    open()
  }
}

/** 三维场景中的锚点层，负责创建、更新与销毁锚点及其标签。 */
export class AnchorLayer {
  readonly group = new THREE.Group()
  private readonly host: HTMLElement | null
  private entries: AnchorEntry[] = []
  private geometry: THREE.SphereGeometry | null = null
  private radius = MIN_DOT_RADIUS

  /**
   * 初始化锚点层并绑定主题宿主元素。
   * @param host 宿主容器元素
   */
  constructor(host: HTMLElement | null) {
    this.host = host
    this.group.name = 'twin-anchors'
  }

  /**
   * 根据配置重建可见锚点及其详情入口。
   * @param anchors 锚点配置列表
   * @param details 部件详情打开回调映射
   */
  build(
    anchors: readonly TwinAnchor[],
    details?: ReadonlyMap<string, () => void>,
  ): void {
    this.clear()
    const shown = anchors.filter((anchor) => anchor.visibility.visible)
    if (shown.length === 0) return
    const geometry = new THREE.SphereGeometry(1, DOT_SEGMENTS_H, DOT_SEGMENTS_V)
    this.geometry = geometry
    const color =
      resolveColorSpec(ACCENT_COLOR_TOKEN, this.host) ??
      new THREE.Color(ACCENT_FALLBACK)
    for (const anchor of shown) {
      this.entries.push(
        this.createEntry(
          anchor,
          geometry,
          color,
          details?.get(anchor.detailPartId ?? ''),
        ),
      )
    }
    this.applyRadius()
  }

  /**
   * 刷新所有锚点的读数文本与状态外观。
   * @param values 锚点实时值映射
   */
  setValues(values: TwinAnchorValues): void {
    for (const entry of this.entries) {
      const value = values[entry.anchor.id]
      const reading = anchorReading(entry.anchor, value)
      entry.valueEl.textContent = reading.text
      applyBadgeState(entry, value, reading.hasReading)
    }
  }

  /**
   * 按当前取景距离更新锚点显隐与不透明度。
   * @param context 当前帧相机与轨道中心上下文
   */
  applyDistance(context: DistanceContext): void {
    for (const entry of this.entries) {
      const state = resolveVisibility(
        entry.anchor.visibility,
        distanceResolver(context, entry.anchor.position, null),
      )
      entry.dot.visible = state.visible
      entry.label.visible = state.visible
      entry.material.opacity = DOT_OPACITY * state.opacity
      entry.label.element.style.opacity = String(state.opacity)
    }
  }

  /**
   * 按模型体量调整锚点尺寸。
   * @param modelDiagonal 模型包围盒对角线长度
   */
  setWorldScale(modelDiagonal: number): void {
    const usable =
      Number.isFinite(modelDiagonal) && modelDiagonal > 0 ? modelDiagonal : 1
    this.radius = Math.min(
      MAX_DOT_RADIUS,
      Math.max(MIN_DOT_RADIUS, usable * DOT_RADIUS_RATIO),
    )
    this.applyRadius()
  }

  /** 销毁锚点层并释放关联资源。 */
  dispose(): void {
    this.clear()
  }

  /**
   * 创建单个锚点对象及其标签。
   * @param anchor 锚点配置
   * @param geometry 共用球体几何
   * @param color 锚点颜色
   * @param openDetail 详情打开回调
   */
  private createEntry(
    anchor: TwinAnchor,
    geometry: THREE.SphereGeometry,
    color: THREE.Color,
    openDetail?: () => void,
  ): AnchorEntry {
    const material = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: DOT_OPACITY,
      depthTest: false,
    })
    const dot = new THREE.Mesh(geometry, material)
    dot.position.set(...anchor.position)
    dot.renderOrder = ANCHOR_RENDER_ORDER
    const element = document.createElement('div')
    const inner = document.createElement(openDetail ? 'button' : 'div')
    element.append(inner)
    const nameEl = document.createElement('span')
    nameEl.textContent = anchor.name
    inner.append(nameEl)
    const prefix = anchor.label.trim()
    if (prefix !== '') {
      const prefixEl = document.createElement('span')
      prefixEl.textContent = prefix
      inner.append(prefixEl)
    }
    const valueEl = document.createElement('span')
    valueEl.textContent = NO_VALUE_TEXT
    inner.append(valueEl)
    styleLabel(inner, valueEl)
    valueEl.style.color = 'var(--twin-anchor-accent, var(--accent-primary))'
    const hasDetail = inner instanceof HTMLButtonElement && Boolean(openDetail)
    if (inner instanceof HTMLButtonElement && openDetail)
      styleDetailButton(inner, openDetail)
    const label = new CSS2DObject(element)
    this.group.add(dot, label)
    return { anchor, dot, material, label, valueEl, badge: inner, hasDetail }
  }

  /** 将当前球体半径与标签偏移应用到全部锚点。 */
  private applyRadius(): void {
    for (const entry of this.entries) {
      entry.dot.scale.setScalar(this.radius)
      entry.label.position.copy(entry.dot.position)
      entry.label.position.y += this.radius * LABEL_LIFT
    }
  }

  /** 清理全部锚点对象、标签元素与材质几何。 */
  private clear(): void {
    for (const entry of this.entries) {
      entry.badge.onclick = null
      entry.label.element.remove()
      this.group.remove(entry.dot, entry.label)
      entry.material.dispose()
    }
    this.geometry?.dispose()
    this.geometry = null
    this.entries = []
  }
}
