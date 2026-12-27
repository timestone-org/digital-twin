/** @fileoverview 页面内图文档、属性草稿与撤销栈。 */
import { newClientUuid } from '@/api/idempotency'
import { useToast } from '@dt/ui'
import { computed, ref, shallowRef } from 'vue'
import { alignNodes, type Alignment } from './geometry'
import { validate } from './graph'
import {
  clone,
  connectNodes,
  insertNode,
  moveNodes,
  removeSelection,
} from './mutations'
import type { GraphDocument, GraphNode, NodeKind } from './types'
/** 节点属性编辑草稿字段集合。 */
export type NodeDraft = Pick<GraphNode, 'code' | 'name' | 'parameter' | 'order'>

const DEFAULT_VIEWPORT: GraphDocument['viewport'] = { x: 0, y: 0, zoom: 1 } // 默认画布视口状态

/**
 * 判断两组画布视口参数是否完全一致。
 * @param left 左侧视口状态
 * @param right 右侧视口状态
 */
function sameViewport(
  left: GraphDocument['viewport'],
  right: GraphDocument['viewport'],
): boolean {
  return left.x === right.x && left.y === right.y && left.zoom === right.zoom
}

/**
 * 判断待提交文档是否仅变更了视口而未改动其他字段。
 * @param current 当前文档对象
 * @param next 待提交文档对象
 */
function isViewportOnlyChange(
  current: GraphDocument,
  next: GraphDocument,
): boolean {
  return (
    current.schemaVersion === next.schemaVersion &&
    current.templateId === next.templateId &&
    current.title === next.title &&
    current.paper === next.paper &&
    current.nodes === next.nodes &&
    current.edges === next.edges
  )
}

/** 创建图文档编辑、选择、草稿与历史栈的响应式状态。 */
export function createState() {
  const document = shallowRef<GraphDocument | null>(null)
  const viewport = shallowRef<GraphDocument['viewport']>(DEFAULT_VIEWPORT)
  const selectedIds = ref<string[]>([])
  const edgeId = ref('')
  const drafts = ref<Record<string, Partial<NodeDraft>>>({})
  const past = shallowRef<GraphDocument[]>([])
  const future = shallowRef<GraphDocument[]>([])
  const toast = useToast()
  const selected = computed(
    () =>
      document.value?.nodes.find((node) => node.id === selectedIds.value[0]) ??
      null,
  )
  const editing = computed(() =>
    selected.value
      ? { ...selected.value, ...drafts.value[selected.value.id] }
      : null,
  )
  const hasDrafts = computed(() => Object.keys(drafts.value).length > 0)
  return {
    document,
    viewport,
    selectedIds,
    edgeId,
    drafts,
    past,
    future,
    toast,
    selected,
    editing,
    hasDrafts,
  }
}

/** 管理图文档变更、属性草稿及撤销重做的控制器。 */
export class Controller {
  /**
   * 构造图文档编辑控制器。
   * @param state 图文档响应式状态
   */
  constructor(readonly state: ReturnType<typeof createState>) {}
  /**
   * 选中指定连线并清空节点选择。
   * @param id 目标连线标识
   */
  selectEdge = (id: string) => {
    this.select([])
    this.state.edgeId.value = id
  }
  /**
   * 更新选中的节点集合并清空连线选择。
   * @param ids 选中的节点标识列表
   */
  select = (ids: string[]) => {
    this.state.selectedIds.value = ids
    this.state.edgeId.value = ''
  }
  /**
   * 载入新的图文档并重置草稿、选择与撤销历史。
   * @param value 待载入的图文档或空值
   */
  install = (value: GraphDocument | null) => {
    this.state.document.value = value === null ? null : clone(value)
    this.state.viewport.value =
      this.state.document.value?.viewport ?? DEFAULT_VIEWPORT
    this.state.drafts.value = {}
    this.state.past.value = []
    this.state.future.value = []
    this.select([])
  }
  /**
   * 原地更新画布视口而不触发文档内容重算与撤销入栈。
   * @param next 目标画布视口
   */
  setViewport = (next: GraphDocument['viewport']) => {
    const current = this.state.document.value
    if (!current || sameViewport(this.state.viewport.value, next)) return
    current.viewport = next
    this.state.viewport.value = next
  }
  /**
   * 提交新版本图文档并按需记录到撤销历史。
   * @param value 新的图文档内容
   * @param history 是否记入撤销栈
   */
  commit = (value: GraphDocument, history = true) => {
    const current = this.state.document.value
    if (value === current) return
    if (!history && current && isViewportOnlyChange(current, value)) {
      this.setViewport(value.viewport)
      return
    }
    if (JSON.stringify(value) === JSON.stringify(current)) return
    if (history && current) {
      this.state.past.value = [
        ...this.state.past.value.slice(-59),
        clone(current),
      ]
      this.state.future.value = []
    }
    this.state.document.value = value
    this.state.viewport.value = value.viewport
  }
  /** 校验并应用全部暂存的节点属性草稿。 */
  applyDrafts = () => {
    const value = this.state.document.value
    if (!value || !this.state.hasDrafts.value) return
    this.commit(
      validate({
        ...clone(value),
        nodes: value.nodes.map((node) => ({
          ...node,
          ...this.state.drafts.value[node.id],
        })),
      }),
    )
    this.state.drafts.value = {}
  }
  /**
   * 更新当前选中节点的局部属性草稿。
   * @param patch 待合并的属性变更
   */
  patchDraft = (patch: Partial<NodeDraft>) => {
    if (this.state.selected.value)
      this.state.drafts.value = {
        ...this.state.drafts.value,
        [this.state.selected.value.id]: {
          ...this.state.drafts.value[this.state.selected.value.id],
          ...patch,
        },
      }
  }
  /** 丢弃全部未应用的节点属性草稿。 */
  discardDrafts = () => {
    this.state.drafts.value = {}
  }
  /**
   * 执行编辑操作并在抛出异常时向用户展示错误提示。
   * @param action 待执行的编辑操作
   */
  safely = (action: () => void) => {
    try {
      action()
    } catch (error) {
      this.state.toast.error(
        error instanceof Error ? error.message : '图配置无效',
      )
    }
  }
  /**
   * 在指定坐标新增节点并切换为选中态。
   * @param kind 节点类型
   * @param position 新增节点的画布坐标
   */
  add = (kind: NodeKind, position: GraphNode['position']) => {
    const current = this.state.document.value
    if (!current) return
    const id = newClientUuid()
    this.safely(() => {
      this.commit(insertNode(current, kind, position, id))
      this.select([id])
    })
  }
  /**
   * 在上下游节点之间建立连接。
   * @param source 上游节点标识
   * @param target 下游节点标识
   */
  connect = (source: string, target: string) => {
    const current = this.state.document.value
    if (current)
      this.safely(() =>
        this.commit(connectNodes(current, source, target, newClientUuid())),
      )
  }
  /** 删除当前选中的节点或连线并清理关联草稿。 */
  remove = () => {
    if (!this.state.document.value) return
    this.commit(
      removeSelection(
        this.state.document.value,
        this.state.selectedIds.value,
        this.state.edgeId.value,
      ),
    )
    this.state.drafts.value = Object.fromEntries(
      Object.entries(this.state.drafts.value).filter(
        ([id]) => !this.state.selectedIds.value.includes(id),
      ),
    )
    this.select([])
  }
  /**
   * 批量更新指定节点的画布坐标。
   * @param positions 节点标识及新坐标列表
   */
  move = (positions: readonly Pick<GraphNode, 'id' | 'position'>[]) => {
    const current = this.state.document.value
    if (current) this.safely(() => this.commit(moveNodes(current, positions)))
  }
  /**
   * 按指定方式对齐或等距分布当前选中的节点。
   * @param action 对齐或分布方式
   */
  align = (action: Alignment) => {
    this.move(
      alignNodes(
        this.state.document.value?.nodes.filter((node) =>
          this.state.selectedIds.value.includes(node.id),
        ) ?? [],
        action,
      ),
    )
  }
  /**
   * 按给定像素偏移量微调当前选中节点的位置。
   * @param dx 横向偏移量
   * @param dy 纵向偏移量
   */
  nudge = (dx: number, dy: number) => {
    this.move(
      (this.state.document.value?.nodes ?? [])
        .filter((node) => this.state.selectedIds.value.includes(node.id))
        .map((node) => ({
          id: node.id,
          position: {
            x: Math.max(-100000, Math.min(100000, node.position.x + dx)),
            y: Math.max(-100000, Math.min(100000, node.position.y + dy)),
          },
        })),
    )
  }
  /**
   * 撤销或重做最近一次图文档变更。
   * @param redo 为真时执行重做，否则执行撤销
   */
  undo = (redo = false) => {
    const source = redo ? this.state.future : this.state.past,
      target = redo ? this.state.past : this.state.future
    const value = source.value.at(-1)
    if (!value || !this.state.document.value) return
    target.value = [...target.value, clone(this.state.document.value)]
    source.value = source.value.slice(0, -1)
    this.state.document.value = value
    this.state.viewport.value = value.viewport
    this.state.drafts.value = {}
    this.select([])
  }
}
