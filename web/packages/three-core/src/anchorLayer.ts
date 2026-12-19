/**
 * @fileoverview 锚点层：世界坐标上的一个小球 + 一张 CSS2D 读数标签。
 * ⚠ 标签文本一律走 `textContent`——锚点名、前缀与单位都是用户可控文本，
 * 拼进 `innerHTML` 就是一个注入点（code-style-typescript §10）。
 */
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

/** 没有读数时的占位符 */
const NO_VALUE_TEXT = '—'
/** token 取不出时的装饰色兜底，只影响小球外观、不影响任何读数 */
const ACCENT_FALLBACK = '#00cefc'
const DOT_SEGMENTS_H = 12
const DOT_SEGMENTS_V = 8
/** 小球半径相对模型对角线 */
const DOT_RADIUS_RATIO = 0.006
const MIN_DOT_RADIUS = 0.02
const MAX_DOT_RADIUS = 0.6
/** 标签相对小球半径的上抬倍数 */
const LABEL_LIFT = 2.2
/** 锚点压在模型之上 */
const ANCHOR_RENDER_ORDER = 920
/** 小球自带的不透明度，距离淡出在它之上再乘一个系数 */
const DOT_OPACITY = 0.95

/** 详情入口按钮默认提示 */
const DETAIL_BUTTON_TITLE = '打开部件详情'
/** 陈旧读数的可读提示 */
const STALE_HINT = '数据可能过期'

interface AnchorEntry {
  anchor: TwinAnchor
  dot: THREE.Mesh
  /** 小球材质，淡出按 `DOT_OPACITY` 成比例缩。 */
  material: THREE.MeshBasicMaterial
  label: CSS2DObject
  valueEl: HTMLElement
  badge: HTMLElement
  hasDetail: boolean
}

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
 * 读数正文（不含前缀）；取不到或处于 pending/error 时统一显示占位符，不残留孤立单位。
 * ⚠ 前缀另成一节画在读数前面：拼进强调色的读数里，会和锚点名连成一串。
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

/** 锚点层。一个实例绑一份场景，换模型时 `build` 重建。 */
export class AnchorLayer {
  readonly group = new THREE.Group()
  private readonly host: HTMLElement | null
  private entries: AnchorEntry[] = []
  private geometry: THREE.SphereGeometry | null = null
  private radius = MIN_DOT_RADIUS

  constructor(host: HTMLElement | null) {
    this.host = host
    this.group.name = 'twin-anchors'
  }

  /**
   * 重建全部锚点；`visible` 为假的锚点不建对象。
   * @param anchors 归一化后的锚点
   */
  build(
    anchors: readonly TwinAnchor[],
    details?: ReadonlyMap<string, () => void>,
  ): void {
    this.clear()
    // 只认作者直接置的显隐；随距离派生的那部分归取景层，不在这里算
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
   * 刷新读数文本。
   * @param values 缝合后的锚点实时值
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
   * 按这一帧的取景状态更新显隐与淡出。
   * ⚠ CSS2D 的标签靠 `object.visible` 隐藏（CSS2DRenderer 会跟着把元素
   * `display: none`），改元素的 class 是没用的。
   * @param context 这一帧的相机与轨道中心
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
   * 小球尺寸跟模型体量走，否则大模型上它小成一个点、小模型上糊成一片。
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

  dispose(): void {
    this.clear()
  }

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
    // ⚠ 排版挂在里层：CSS2D 渲染器逐帧改根元素的 display 来显隐，根上的 flex 与 gap
    //   会被冲掉，几段文字于是首尾相接连成一串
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

  private applyRadius(): void {
    for (const entry of this.entries) {
      entry.dot.scale.setScalar(this.radius)
      entry.label.position.copy(entry.dot.position)
      entry.label.position.y += this.radius * LABEL_LIFT
    }
  }

  // ⚠ CSS2D 的 DOM 元素挂在标签层容器里，光从场景图上摘下对象带不走它——
  // 漏了这一步，卸载后标签还留在页面上飘着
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
