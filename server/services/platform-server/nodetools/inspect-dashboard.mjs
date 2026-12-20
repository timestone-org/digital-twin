/**
 * @fileoverview 采集大屏渲染树的节点可见边界与视觉诊断结果。
 */

/**
 * 检查渲染舞台内各节点的越界、遮挡、图片加载及文本溢出情况。
 * @param input 诊断配置与焦点节点选项
 */
export function inspect(input) {
  const stage = document.querySelector('[data-test="public-stage"]')
  const stageBox = stage.getBoundingClientRect()
  const issues = []
  const ignores = new Set(input.intentional_overlaps.map(pair => pair.covered + ':' + pair.covering))
  const elements = [...stage.querySelectorAll('[data-dashboard-node-id]')]
  const focus = elements.find(e => e.dataset.dashboardNodeId === input.focus_node_id)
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
    if (r.left < stageBox.left-1 || r.top < stageBox.top-1 || r.right > stageBox.right+1 || r.bottom > stageBox.bottom+1)
      issues.push({code:'out_of_bounds', node_id:id})
    const seen = new Map()
    for (const [fx,fy] of [[.5,.5],[.2,.2],[.8,.2],[.2,.8],[.8,.8]]) {
      const hit = document.elementFromPoint(r.left+r.width*fx, r.top+r.height*fy)?.closest('[data-dashboard-node-id]')
      if (!hit || el.contains(hit) || hit.contains(el)) continue
      const other=hit.dataset.dashboardNodeId
      if (!ignores.has(id+':'+other)) seen.set(other,(seen.get(other) || 0)+1)
    }
    for (const [other,count] of seen) if(count>=3)
      issues.push({code:'possible_occlusion',node_id:id,covering:other,samples:count,total_samples:5})
    const descendants=[...el.querySelectorAll('*')].filter(item=>item.closest('[data-dashboard-node-id]')===el)
    if(descendants.some(item=>item instanceof HTMLImageElement && item.complete && !item.naturalWidth))
      issues.push({code:'image_load_failed',node_id:id})
    if(descendants.some(item=>{
      const css=getComputedStyle(item)
      return item instanceof HTMLElement && item.textContent?.trim() &&
        ((['hidden','clip'].includes(css.overflowX)&&item.scrollWidth>item.clientWidth+1) ||
         (['hidden','clip'].includes(css.overflowY)&&item.scrollHeight>item.clientHeight+1))
    })) issues.push({code:'text_overflow',node_id:id})
  }
  return {clip:focus?crop(focus.getBoundingClientRect()):null,visible_nodes:elements.length,
    issues:issues.slice(0,200),issue_count:issues.length,truncated:issues.length>200}
}
