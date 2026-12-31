/**
 * @fileoverview 采集大屏渲染树的节点与 2D 孪生内部设备可见边界与视觉诊断结果。
 */

const TEXT_OVERLAP_TOLERANCE_PX = 1 // 内部文本重叠判定容差像素
const DEVICE_OVERLAP_TOLERANCE_PX = 2 // 内部设备重叠判定容差像素
const DEVICE_OVERLAP_MIN_RATIO = 0.05 // 内部设备重叠面积占比阈值
const BOUNDS_TOLERANCE_PX = 1 // 舞台越界容差像素
const PRIM_BOUNDS_TOLERANCE_PX = 2 // 内部图元相对设备盒越界容差像素
const MIN_VISIBLE_OPACITY = 0.01 // 判定元素可见的最小透明度
const MAX_ISSUES = 200 // 单次诊断最多返回的问题数
const MAX_TEXT_PREVIEW = 80 // 诊断消息中保留的文本最大字符数

/**
 * 将浮点数保留一位小数。
 * @param value 待舍入数值
 */
function round1(value) {
  return Math.round(value * 10) / 10
}

/**
 * 将正数溢出量保留一位小数，非正数归零。
 * @param value 原始溢出量
 */
function roundPos(value) {
  return value > 0 ? round1(value) : 0
}

/**
 * 将 DOMRect 转换为可序列化的紧凑矩形对象。
 * @param rect 浏览器矩形对象
 */
function roundRect(rect) {
  return {
    x: round1(rect.left),
    y: round1(rect.top),
    width: round1(rect.width),
    height: round1(rect.height),
  }
}

/**
 * 计算两个矩形的交集，无有效交集时返回 null。
 * @param a 第一个矩形
 * @param b 第二个矩形
 */
function intersectRect(a, b) {
  const left = Math.max(a.left, b.left)
  const top = Math.max(a.top, b.top)
  const right = Math.min(a.right, b.right)
  const bottom = Math.min(a.bottom, b.bottom)
  const width = right - left
  const height = bottom - top
  if (width <= 0 || height <= 0) return null
  return { left, top, right, bottom, width, height }
}

/**
 * 判断元素在指定边界容器内是否处于可见状态。
 * @param el 待检查元素
 * @param boundary 向上遍历终止的祖先容器
 */
function isVisibleElement(el, boundary) {
  const rect = el.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return false
  let cur = el
  while (cur) {
    if (cur.getAttribute?.('data-status') === 'hidden') return false
    const css = getComputedStyle(cur)
    if (
      css.display === 'none' ||
      css.visibility === 'hidden' ||
      Number.parseFloat(css.opacity) <= MIN_VISIBLE_OPACITY
    ) {
      return false
    }
    if (cur === boundary) break
    cur = cur.parentElement
  }
  return true
}

/**
 * 测量文本图元的实际文字渲染包围盒。
 * @param el 文本图元元素
 * @param elRect 元素自身布局矩形
 */
function measureTextRects(el, elRect) {
  let raw = elRect
  try {
    if (typeof document.createRange === 'function') {
      const range = document.createRange()
      range.selectNodeContents(el)
      const measured = range.getBoundingClientRect()
      if (measured && measured.width > 0 && measured.height > 0) {
        raw = measured
      }
    }
  } catch {
    raw = elRect
  }
  const css = getComputedStyle(el)
  const clipX = ['hidden', 'clip'].includes(css.overflowX)
  const clipY = ['hidden', 'clip'].includes(css.overflowY)
  const left = clipX ? Math.max(raw.left, elRect.left) : raw.left
  const right = clipX ? Math.min(raw.right, elRect.right) : raw.right
  const top = clipY ? Math.max(raw.top, elRect.top) : raw.top
  const bottom = clipY ? Math.min(raw.bottom, elRect.bottom) : raw.bottom
  const clipped =
    right > left && bottom > top
      ? { left, top, right, bottom, width: right - left, height: bottom - top }
      : elRect
  return { raw, visible: clipped }
}

/**
 * 判断内部图元是否为包含有效文字的叶子文本节点。
 * @param primEl 图元元素
 */
function isLeafTextPrim(primEl) {
  if (!(primEl instanceof HTMLElement)) return false
  if (typeof SVGElement !== 'undefined' && primEl instanceof SVGElement) {
    return false
  }
  if (primEl.querySelector('[data-prim-id]') !== null) return false
  return Boolean(primEl.textContent?.trim())
}

/**
 * 判断问题条目是否与指定内部设备过滤条件相关。
 * @param issue 诊断问题对象
 * @param focusEntityId 可选内部设备标识
 */
function matchesEntityFilter(issue, focusEntityId) {
  if (!focusEntityId) return true
  return (
    issue.device_id === focusEntityId || issue.other_device_id === focusEntityId
  )
}

/**
 * 检查单个 2D 孪生舞台内部的重复设备、越界、设备重叠及文本重叠与裁字问题。
 * @param moduleNodeId 外层大屏节点标识
 * @param twinStage 2D 孪生舞台根元素
 * @param focusEntityId 可选内部设备过滤标识
 * @param issues 问题输出数组
 */
function inspectTwin2dStage(moduleNodeId, twinStage, focusEntityId, issues) {
  const stageRect = twinStage.getBoundingClientRect()
  const deviceEls = [...twinStage.querySelectorAll('[data-test="node"][data-id]')]
  const idCounts = new Map()
  for (const devEl of deviceEls) {
    const devId = devEl.getAttribute('data-id') || ''
    idCounts.set(devId, (idCounts.get(devId) || 0) + 1)
  }
  for (const [devId, count] of idCounts) {
    if (count > 1) {
      const issue = {
        code: 'internal_duplicate_device',
        module_node_id: moduleNodeId,
        device_id: devId,
        count,
      }
      if (matchesEntityFilter(issue, focusEntityId)) issues.push(issue)
    }
  }
  const visibleDevices = []
  const textItems = []
  for (const devEl of deviceEls) {
    if (!isVisibleElement(devEl, twinStage)) continue
    const devId = devEl.getAttribute('data-id') || ''
    const devRect = devEl.getBoundingClientRect()
    visibleDevices.push({ id: devId, el: devEl, rect: devRect })
    const overLeft = stageRect.left - devRect.left
    const overTop = stageRect.top - devRect.top
    const overRight = devRect.right - stageRect.right
    const overBottom = devRect.bottom - stageRect.bottom
    if (Math.max(overLeft, overTop, overRight, overBottom) > BOUNDS_TOLERANCE_PX) {
      const issue = {
        code: 'internal_out_of_bounds',
        module_node_id: moduleNodeId,
        device_id: devId,
        rect: roundRect(devRect),
        stage_rect: roundRect(stageRect),
        overflow: {
          left: roundPos(overLeft),
          top: roundPos(overTop),
          right: roundPos(overRight),
          bottom: roundPos(overBottom),
        },
      }
      if (matchesEntityFilter(issue, focusEntityId)) issues.push(issue)
    }
    collectDeviceTextPrims(
      moduleNodeId,
      devId,
      devEl,
      devRect,
      stageRect,
      focusEntityId,
      textItems,
      issues,
    )
  }
  checkDeviceOverlaps(moduleNodeId, visibleDevices, focusEntityId, issues)
  checkInternalTextOverlaps(moduleNodeId, textItems, focusEntityId, issues)
}

/**
 * 采集单个可见 2D 设备内的叶子文本图元并检查裁字与相对越界。
 * @param moduleNodeId 外层大屏节点标识
 * @param deviceId 内部设备标识
 * @param devEl 设备根元素
 * @param devRect 设备渲染矩形
 * @param stageRect 2D 舞台渲染矩形
 * @param focusEntityId 可选内部设备过滤标识
 * @param textItems 文本图元采集列表
 * @param issues 问题输出数组
 */
function collectDeviceTextPrims(
  moduleNodeId,
  deviceId,
  devEl,
  devRect,
  stageRect,
  focusEntityId,
  textItems,
  issues,
) {
  for (const primEl of devEl.querySelectorAll('[data-prim-id]')) {
    if (!isLeafTextPrim(primEl) || !isVisibleElement(primEl, devEl)) continue
    const primId = primEl.getAttribute('data-prim-id') || ''
    const text = (primEl.textContent || '').trim()
    const elRect = primEl.getBoundingClientRect()
    const { raw, visible } = measureTextRects(primEl, elRect)
    const css = getComputedStyle(primEl)
    const clipOverflowX = ['hidden', 'clip'].includes(css.overflowX)
      ? Math.max(0, primEl.scrollWidth - primEl.clientWidth)
      : 0
    const clipOverflowY = ['hidden', 'clip'].includes(css.overflowY)
      ? Math.max(0, primEl.scrollHeight - primEl.clientHeight)
      : 0
    const paintOverflowX = Math.max(
      0,
      raw.right - elRect.right,
      elRect.left - raw.left,
    )
    const paintOverflowY = Math.max(
      0,
      raw.bottom - elRect.bottom,
      elRect.top - raw.top,
    )
    const overflowX = Math.max(clipOverflowX, paintOverflowX)
    const overflowY = Math.max(clipOverflowY, paintOverflowY)
    if (
      clipOverflowX > BOUNDS_TOLERANCE_PX ||
      clipOverflowY > BOUNDS_TOLERANCE_PX ||
      paintOverflowX > PRIM_BOUNDS_TOLERANCE_PX ||
      paintOverflowY > PRIM_BOUNDS_TOLERANCE_PX
    ) {
      const issue = {
        code: 'internal_text_overflow',
        module_node_id: moduleNodeId,
        device_id: deviceId,
        prim_id: primId,
        text: text.slice(0, MAX_TEXT_PREVIEW),
        rect: roundRect(elRect),
        overflow_px: { x: round1(overflowX), y: round1(overflowY) },
      }
      if (matchesEntityFilter(issue, focusEntityId)) issues.push(issue)
    }
    checkPrimBounds(
      moduleNodeId,
      deviceId,
      primId,
      text,
      elRect,
      visible,
      devRect,
      stageRect,
      focusEntityId,
      issues,
    )
    textItems.push({
      deviceId,
      primId,
      el: primEl,
      text,
      rect: visible,
    })
  }
}

/**
 * 检查单个文本图元是否超出所属设备盒或 2D 舞台边界。
 * @param moduleNodeId 外层大屏节点标识
 * @param deviceId 内部设备标识
 * @param primId 图元标识
 * @param text 文本内容
 * @param elRect 图元盒矩形
 * @param textRect 实际文字矩形
 * @param devRect 设备矩形
 * @param stageRect 2D 舞台矩形
 * @param focusEntityId 可选内部设备过滤标识
 * @param issues 问题输出数组
 */
function checkPrimBounds(
  moduleNodeId,
  deviceId,
  primId,
  text,
  elRect,
  textRect,
  devRect,
  stageRect,
  focusEntityId,
  issues,
) {
  const stageOver = {
    left: stageRect.left - textRect.left,
    top: stageRect.top - textRect.top,
    right: textRect.right - stageRect.right,
    bottom: textRect.bottom - stageRect.bottom,
  }
  if (
    Math.max(stageOver.left, stageOver.top, stageOver.right, stageOver.bottom) >
    BOUNDS_TOLERANCE_PX
  ) {
    const issue = {
      code: 'internal_out_of_bounds',
      module_node_id: moduleNodeId,
      device_id: deviceId,
      prim_id: primId,
      text: text.slice(0, MAX_TEXT_PREVIEW),
      rect: roundRect(textRect),
      stage_rect: roundRect(stageRect),
      overflow: {
        left: roundPos(stageOver.left),
        top: roundPos(stageOver.top),
        right: roundPos(stageOver.right),
        bottom: roundPos(stageOver.bottom),
      },
    }
    if (matchesEntityFilter(issue, focusEntityId)) issues.push(issue)
  }
  const centerX = (elRect.left + elRect.right) / 2
  const centerY = (elRect.top + elRect.bottom) / 2
  const anchoredInside =
    centerX >= devRect.left &&
    centerX <= devRect.right &&
    centerY >= devRect.top &&
    centerY <= devRect.bottom
  if (!anchoredInside) return
  const devOver = {
    left: devRect.left - textRect.left,
    top: devRect.top - textRect.top,
    right: textRect.right - devRect.right,
    bottom: textRect.bottom - devRect.bottom,
  }
  if (
    Math.max(devOver.left, devOver.top, devOver.right, devOver.bottom) >
    PRIM_BOUNDS_TOLERANCE_PX
  ) {
    const issue = {
      code: 'internal_prim_out_of_bounds',
      module_node_id: moduleNodeId,
      device_id: deviceId,
      prim_id: primId,
      text: text.slice(0, MAX_TEXT_PREVIEW),
      rect: roundRect(textRect),
      device_rect: roundRect(devRect),
      overflow: {
        left: roundPos(devOver.left),
        top: roundPos(devOver.top),
        right: roundPos(devOver.right),
        bottom: roundPos(devOver.bottom),
      },
    }
    if (matchesEntityFilter(issue, focusEntityId)) issues.push(issue)
  }
}

/**
 * 检测同舞台内两台可见 2D 设备的外接盒重叠。
 * @param moduleNodeId 外层大屏节点标识
 * @param devices 可见设备列表
 * @param focusEntityId 可选内部设备过滤标识
 * @param issues 问题输出数组
 */
function checkDeviceOverlaps(moduleNodeId, devices, focusEntityId, issues) {
  for (let i = 0; i < devices.length; i += 1) {
    for (let j = i + 1; j < devices.length; j += 1) {
      const a = devices[i]
      const b = devices[j]
      const inter = intersectRect(a.rect, b.rect)
      if (!inter) continue
      if (
        inter.width <= DEVICE_OVERLAP_TOLERANCE_PX ||
        inter.height <= DEVICE_OVERLAP_TOLERANCE_PX
      ) {
        continue
      }
      const minArea = Math.min(
        a.rect.width * a.rect.height,
        b.rect.width * b.rect.height,
      )
      if (minArea <= 0 || (inter.width * inter.height) / minArea < DEVICE_OVERLAP_MIN_RATIO) {
        continue
      }
      const issue = {
        code: 'internal_device_overlap',
        module_node_id: moduleNodeId,
        device_id: a.id,
        other_device_id: b.id,
        rect: roundRect(a.rect),
        other_rect: roundRect(b.rect),
        overlap_rect: roundRect(inter),
        overlap_px: { width: round1(inter.width), height: round1(inter.height) },
      }
      if (matchesEntityFilter(issue, focusEntityId)) issues.push(issue)
    }
  }
}

/**
 * 检测同舞台内可见文本图元之间的渲染矩形重叠。
 * @param moduleNodeId 外层大屏节点标识
 * @param textItems 采集到的可见文本图元列表
 * @param focusEntityId 可选内部设备过滤标识
 * @param issues 问题输出数组
 */
function checkInternalTextOverlaps(moduleNodeId, textItems, focusEntityId, issues) {
  for (let i = 0; i < textItems.length; i += 1) {
    for (let j = i + 1; j < textItems.length; j += 1) {
      const a = textItems[i]
      const b = textItems[j]
      if (a.el.contains(b.el) || b.el.contains(a.el)) continue
      const inter = intersectRect(a.rect, b.rect)
      if (!inter) continue
      if (
        inter.width <= TEXT_OVERLAP_TOLERANCE_PX ||
        inter.height <= TEXT_OVERLAP_TOLERANCE_PX
      ) {
        continue
      }
      const issue = {
        code: 'internal_text_overlap',
        module_node_id: moduleNodeId,
        device_id: a.deviceId,
        prim_id: a.primId,
        other_device_id: b.deviceId,
        other_prim_id: b.primId,
        text: a.text.slice(0, MAX_TEXT_PREVIEW),
        other_text: b.text.slice(0, MAX_TEXT_PREVIEW),
        rect: roundRect(a.rect),
        other_rect: roundRect(b.rect),
        overlap_rect: roundRect(inter),
        overlap_px: { width: round1(inter.width), height: round1(inter.height) },
      }
      if (matchesEntityFilter(issue, focusEntityId)) issues.push(issue)
    }
  }
}

/**
 * 按焦点节点或内部设备查找需要裁切的 DOM 目标元素。
 * @param stage 渲染舞台根元素
 * @param focus 外层焦点节点元素
 * @param focusEntityId 可选内部设备标识
 */
function findClipTarget(stage, focus, focusEntityId) {
  if (!focusEntityId) return focus || null
  const scope = focus || stage
  const devices = [...scope.querySelectorAll('[data-test="node"][data-id]')]
  return devices.find(el => el.getAttribute('data-id') === focusEntityId) || null
}

/**
 * 检查渲染舞台内各节点的越界、遮挡、图片加载、文本溢出及 2D 内部布局问题。
 * @param input 诊断配置与焦点节点选项
 */
export function inspect(input) {
  const stage = document.querySelector('[data-test="public-stage"]')
  const stageBox = stage.getBoundingClientRect()
  const issues = []
  const ignores = new Set(
    (input.intentional_overlaps || []).map(
      pair => pair.covered + ':' + pair.covering,
    ),
  )
  const elements = [...stage.querySelectorAll('[data-dashboard-node-id]')]
  const focus = elements.find(
    e => e.dataset.dashboardNodeId === input.focus_node_id,
  )
  const focusEntityId = input.focus_entity_id || null
  /**
   * 将元素边界裁剪至当前视口范围内。
   * @param rect 待裁剪的矩形区域
   */
  function crop(rect) {
    const x = Math.max(0, Math.floor(rect.left))
    const y = Math.max(0, Math.floor(rect.top))
    const w = Math.min(innerWidth, Math.ceil(rect.right)) - x
    const h = Math.min(innerHeight, Math.ceil(rect.bottom)) - y
    return w > 0 && h > 0 ? { x, y, width: w, height: h } : null
  }
  for (const el of input.diagnostics ? elements : []) {
    const id = el.dataset.dashboardNodeId
    if (input.focus_node_id && input.focus_node_id !== id) continue
    const r = el.getBoundingClientRect()
    if (
      r.left < stageBox.left - 1 ||
      r.top < stageBox.top - 1 ||
      r.right > stageBox.right + 1 ||
      r.bottom > stageBox.bottom + 1
    ) {
      issues.push({ code: 'out_of_bounds', node_id: id })
    }
    const seen = new Map()
    for (const [fx, fy] of [
      [0.5, 0.5],
      [0.2, 0.2],
      [0.8, 0.2],
      [0.2, 0.8],
      [0.8, 0.8],
    ]) {
      const hit = document
        .elementFromPoint(r.left + r.width * fx, r.top + r.height * fy)
        ?.closest('[data-dashboard-node-id]')
      if (!hit || el.contains(hit) || hit.contains(el)) continue
      const other = hit.dataset.dashboardNodeId
      if (!ignores.has(id + ':' + other)) {
        seen.set(other, (seen.get(other) || 0) + 1)
      }
    }
    for (const [other, count] of seen) {
      if (count >= 3) {
        issues.push({
          code: 'possible_occlusion',
          node_id: id,
          covering: other,
          samples: count,
          total_samples: 5,
        })
      }
    }
    const descendants = [...el.querySelectorAll('*')].filter(
      item => item.closest('[data-dashboard-node-id]') === el,
    )
    if (
      descendants.some(
        item =>
          item instanceof HTMLImageElement &&
          item.complete &&
          !item.naturalWidth,
      )
    ) {
      issues.push({ code: 'image_load_failed', node_id: id })
    }
    if (
      descendants.some(item => {
        const css = getComputedStyle(item)
        return (
          item instanceof HTMLElement &&
          item.textContent?.trim() &&
          ((['hidden', 'clip'].includes(css.overflowX) &&
            item.scrollWidth > item.clientWidth + 1) ||
            (['hidden', 'clip'].includes(css.overflowY) &&
              item.scrollHeight > item.clientHeight + 1))
        )
      })
    ) {
      issues.push({ code: 'text_overflow', node_id: id })
    }
    const twinStage = el.querySelector('.t2-stage')
    if (twinStage) {
      inspectTwin2dStage(id, twinStage, focusEntityId, issues)
    }
  }
  const clipTarget = findClipTarget(stage, focus, focusEntityId)
  return {
    clip: clipTarget ? crop(clipTarget.getBoundingClientRect()) : null,
    visible_nodes: elements.length,
    issues: issues.slice(0, MAX_ISSUES),
    issue_count: issues.length,
    truncated: issues.length > MAX_ISSUES,
  }
}
