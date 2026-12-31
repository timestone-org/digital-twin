/** @fileoverview 运行态视点切换状态与键盘快捷切换管理。 */
import type { TwinCamera, TwinConfig } from '@dt/twin-config'
import { computed, onBeforeUnmount, ref, type ComputedRef, type Ref } from 'vue'

/** 视点切换控制器初始化选项。 */
export interface ViewpointSwitchOptions {
  /** 键盘监听挂载的宿主元素获取器。 */
  element: () => HTMLElement | null
  config: () => TwinConfig
  /** 触发视点切换时的回调。 */
  onSwitch: (camera: TwinCamera) => void
}

/** 视点切换状态与操作接口。 */
export interface ViewpointSwitch {
  /** 按配置顺序排列的可见视点列表。 */
  items: ComputedRef<readonly TwinCamera[]>
  /** 当前激活的视点 ID。 */
  activeId: Ref<string>
  switchTo: (id: string) => void
  attach: () => void
  detach: () => void
}

const MAX_DIGIT_SHORTCUT = 9 // 支持数字快捷键的最大视点序号

// 视点前后翻页按键映射
const STEP_KEYS: Readonly<Record<string, number>> = {
  ']': 1,
  PageDown: 1,
  '[': -1,
  PageUp: -1,
}

/**
 * 判断事件目标是否为可输入文本控件。
 * @param target 键盘事件目标节点
 */
function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target.isContentEditable
  )
}

/**
 * 根据按键解析目标视点 ID。
 * @param key 按键名称
 * @param items 当前可见视点列表
 * @param activeId 当前激活视点 ID
 */
function keyTarget(
  key: string,
  items: readonly TwinCamera[],
  activeId: string,
): string | null {
  if (key >= '1' && key <= String(MAX_DIGIT_SHORTCUT)) {
    return items[Number(key) - 1]?.id ?? null
  }
  const delta = STEP_KEYS[key]
  if (delta === undefined || items.length === 0) return null
  const current = items.findIndex((item) => item.id === activeId)
  const from = current < 0 ? 0 : current
  return items[(from + delta + items.length) % items.length]?.id ?? null
}

/**
 * 创建运行态视点切换控制器并绑定键盘快捷键。
 * @param options 宿主元素、配置与切换回调依赖
 */
export function useViewpointSwitch(
  options: ViewpointSwitchOptions,
): ViewpointSwitch {
  const activeId = ref('')

  const items = computed<readonly TwinCamera[]>(() => {
    const config = options.config()
    if (!config.viewpoints.enabled) return []
    const byId = new Map(config.cameras.map((camera) => [camera.id, camera]))
    const ids =
      config.viewpoints.items.length > 0
        ? config.viewpoints.items
        : config.cameras.map((camera) => camera.id)
    return ids
      .map((id) => byId.get(id))
      .filter((camera): camera is TwinCamera => camera !== undefined)
  })

  /**
   * 切换到指定 ID 的视点。
   * @param id 目标视点 ID
   */
  function switchTo(id: string): void {
    const camera = items.value.find((item) => item.id === id)
    if (camera === undefined) return
    activeId.value = camera.id
    options.onSwitch(camera)
  }

  /**
   * 处理单个快捷键并执行对应视点切换。
   * @param key 按键名称
   */
  function handleKey(key: string): boolean {
    const id = keyTarget(key, items.value, activeId.value)
    if (id === null) return false
    switchTo(id)
    return true
  }

  /**
   * 响应键盘按下事件并分发快捷切换。
   * @param event 键盘事件对象
   */
  function onKeydown(event: KeyboardEvent): void {
    if (isTypingTarget(event.target)) return
    if (!options.config().viewpoints.keyboard) return
    if (items.value.length === 0) return
    if (handleKey(event.key)) event.preventDefault()
  }

  /** 在宿主元素上挂载键盘事件监听。 */
  function attach(): void {
    const element = options.element()
    if (element === null) return
    element.addEventListener('keydown', onKeydown)
  }

  /** 从宿主元素移除键盘事件监听。 */
  function detach(): void {
    options.element()?.removeEventListener('keydown', onKeydown)
  }

  onBeforeUnmount(detach)

  return { items, activeId, switchTo, attach, detach }
}
