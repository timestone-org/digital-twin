/** @fileoverview 层级图的拖动、多选、平移、端口连接与对齐辅助线。 */
import { computed, ref, shallowRef, type Ref } from 'vue'
import { canvasPoint, type Pointer } from './canvasGeometry'
import { dragNodes, nodesInBox, selectionBounds } from './canvasSelection'
import type { Guide } from './geometry'
import type { GraphNode } from './types'
import type { HierarchyEditor } from './useHierarchyDocument'
/** 当前进行中的画布指针手势状态。 */
interface Gesture {
  kind: 'move' | 'pan' | 'select'
  pointerId: number
  start: Pointer
  screen: Pointer
  original: GraphNode[]
  viewport: {
    x: number
    y: number
    zoom: number
  }
}

/**
 * 创建画布交互所需的响应式状态集合。
 * @param editor 层级图文档编辑器引用
 * @param frame 画布外框容器引用
 * @param canEdit 判断当前是否允许编辑的回调
 */
export function createState(
  editor: Ref<HierarchyEditor>,
  frame: Ref<HTMLElement | null>,
  canEdit: () => boolean,
) {
  const snap = ref(true),
    showGuides = ref(true),
    guides = shallowRef<Guide[]>([])
  const temporary = shallowRef<GraphNode[] | null>(null),
    gesture = shallowRef<Gesture | null>(null)
  const connection = ref(''),
    cursor = ref<Pointer | null>(null),
    boxEnd = ref<Pointer | null>(null)
  const nodes = computed(
    () => temporary.value ?? editor.value.document.value?.nodes ?? [],
  )
  const selectionBox = computed(() => {
    const value = gesture.value
    return value?.kind === 'select'
      ? selectionBounds(value.start, boxEnd.value)
      : null
  })
  return {
    snap,
    showGuides,
    guides,
    temporary,
    gesture,
    connection,
    cursor,
    boxEnd,
    nodes,
    selectionBox,
    editor,
    frame,
    canEdit,
  }
}

/** 管理画布节点拖动、框选、平移与端口连线交互。 */
export class Controller {
  /**
   * 构造画布交互控制器。
   * @param state 交互状态集合
   */
  constructor(readonly state: ReturnType<typeof createState>) {}
  /**
   * 将指针事件坐标换算为画布坐标。
   * @param event 指针事件
   */
  point = (event: PointerEvent): Pointer | null => {
    const bounds = this.state.frame.value?.getBoundingClientRect(),
      view = this.state.editor.value.document.value?.viewport
    return bounds && view ? canvasPoint(event, bounds, view) : null
  }
  /**
   * 启动并捕获指定类型的指针手势。
   * @param event 指针事件
   * @param kind 手势类型
   */
  capture = (event: PointerEvent, kind: Gesture['kind']) => {
    const start = this.point(event),
      document = this.state.editor.value.document.value
    if (!start || !document) return
    this.state.frame.value?.focus()
    this.state.frame.value?.setPointerCapture(event.pointerId)
    this.state.gesture.value = {
      kind,
      pointerId: event.pointerId,
      start,
      screen: { x: event.clientX, y: event.clientY },
      original: document.nodes,
      viewport: document.viewport,
    }
  }
  /**
   * 处理节点上的指针按下事件，负责选择与开始拖动。
   * @param node 目标节点
   * @param event 指针事件
   */
  nodeDown = (node: GraphNode, event: PointerEvent) => {
    if (event.button !== 0) return
    const ids = this.state.editor.value.selectedIds.value
    if (event.shiftKey || event.metaKey || event.ctrlKey)
      this.state.editor.value.select(
        ids.includes(node.id)
          ? ids.filter((id) => id !== node.id)
          : [...ids, node.id],
      )
    else if (!ids.includes(node.id)) this.state.editor.value.select([node.id])
    if (
      this.state.canEdit() &&
      this.state.editor.value.selectedIds.value.includes(node.id)
    )
      this.capture(event, 'move')
  }
  /**
   * 处理画布空白区域的指针按下事件，负责清空选择、平移或框选。
   * @param event 指针事件
   */
  backgroundDown = (event: PointerEvent) => {
    if (event.button !== 0 && event.button !== 1) return
    if (event.shiftKey) {
      this.state.editor.value.select([])
      this.capture(event, 'select')
    } else {
      this.state.editor.value.select([])
      this.capture(event, 'pan')
    }
  }
  /**
   * 通过键盘操作开始或完成端口连接。
   * @param id 节点标识
   * @param side 端口方向
   */
  keyPort = (id: string, side: 'in' | 'out') => {
    if (!this.state.canEdit()) return
    if (side === 'out') {
      this.state.connection.value = id
      this.state.cursor.value = null
    } else if (this.state.connection.value) {
      this.state.editor.value.connect(this.state.connection.value, id)
      this.state.connection.value = ''
    }
  }
  /**
   * 处理端口指针按下事件，发起或完成节点连线。
   * @param id 节点标识
   * @param side 端口方向
   * @param event 指针事件
   */
  portDown = (id: string, side: 'in' | 'out', event: PointerEvent) => {
    if (!this.state.canEdit() || event.button !== 0) return
    if (side === 'in' && this.state.connection.value) {
      this.state.editor.value.connect(this.state.connection.value, id)
      this.state.connection.value = ''
      return
    }
    if (side === 'out') {
      this.state.connection.value = id
      this.state.cursor.value = this.point(event)
      this.state.frame.value?.setPointerCapture(event.pointerId)
    }
  }
  /**
   * 根据当前手势或连线状态更新画布预览。
   * @param event 指针事件
   */
  move = (event: PointerEvent) => {
    const current = this.point(event),
      value = this.state.gesture.value
    if (!current) return
    if (this.state.connection.value) this.state.cursor.value = current
    if (!value) return
    if (value.kind === 'pan') {
      const document = this.state.editor.value.document.value
      if (document)
        this.state.editor.value.commit(
          {
            ...document,
            viewport: {
              ...value.viewport,
              x: value.viewport.x + event.clientX - value.screen.x,
              y: value.viewport.y + event.clientY - value.screen.y,
            },
          },
          false,
        )
    } else if (value.kind === 'select') this.state.boxEnd.value = current
    else this.moveSelection(value, current)
  }
  /**
   * 计算并应用当前选中节点的拖动预览位置与辅助线。
   * @param value 当前手势快照
   * @param current 最新画布指针位置
   */
  moveSelection = (value: Gesture, current: Pointer) => {
    const next = dragNodes({
      original: value.original,
      selectedIds: this.state.editor.value.selectedIds.value,
      start: value.start,
      current,
      zoom: value.viewport.zoom,
      snap: this.state.snap.value,
      showGuides: this.state.showGuides.value,
    })
    this.state.guides.value = next.guides
    this.state.temporary.value = next.nodes
  }
  /**
   * 结束指针交互并提交连接、节点移动或框选结果。
   * @param event 指针事件
   */
  finish = (event: PointerEvent) => {
    if (this.state.connection.value) {
      const port = document
        .elementFromPoint(event.clientX, event.clientY)
        ?.closest('[data-port="in"]')
      const target = port?.getAttribute('data-node-id')
      if (target) {
        this.state.editor.value.connect(this.state.connection.value, target)
        this.state.connection.value = ''
      }
    }
    if (this.state.gesture.value?.kind === 'move' && this.state.temporary.value)
      this.state.editor.value.move(this.state.temporary.value)
    const box = this.state.selectionBox.value
    if (box)
      this.state.editor.value.select(nodesInBox(this.state.nodes.value, box))
    this.cancelGesture()
    this.state.frame.value?.releasePointerCapture(event.pointerId)
  }
  /** 重置当前手势相关的临时状态。 */
  cancelGesture = () => {
    this.state.gesture.value = null
    this.state.temporary.value = null
    this.state.guides.value = []
    this.state.boxEnd.value = null
  }
  /** 取消进行中的手势与端口连线预览。 */
  cancel = () => {
    this.cancelGesture()
    this.state.connection.value = ''
    this.state.cursor.value = null
  }
}
