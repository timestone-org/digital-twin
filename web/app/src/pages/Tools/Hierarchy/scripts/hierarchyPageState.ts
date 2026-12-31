/** @fileoverview 层级图页面编排与离开保护。 */
import { useAuthStore } from '@/stores/auth'
import { PERMISSION_CODES } from '@dt/contracts'
import { useConfirm, useToast } from '@dt/ui'
import {
  computed,
  ref,
  shallowRef,
  watch,
  type Ref,
  type ShallowRef,
} from 'vue'
import { blank, clone, signature, drawingSignature } from './mutations'
import { SAMPLE } from './sample'
import type { Drawing, ExportFormat } from './types'
import { useHierarchyCompute } from './useHierarchyCompute'
import { useHierarchyDocument } from './useHierarchyDocument'
import { useHierarchyFiles } from './useHierarchyFiles'
import {
  savingStatus,
  useHierarchyPageLifecycle,
} from './useHierarchyPageLifecycle'
import { useHierarchyProjects } from './useHierarchyProjects'
import { useHierarchySaving } from './useHierarchySaving'

/** 创建层级图页面聚合的响应式状态与生命周期依赖。 */
export function createState() {
  const auth = useAuthStore(),
    toast = useToast(),
    confirm = useConfirm()
  const canEdit = computed(() => auth.can([PERMISSION_CODES.hierarchyManage]))
  const editor = useHierarchyDocument(),
    saving = useHierarchySaving(editor, () => canEdit.value)
  const projects = useHierarchyProjects(saving),
    compute = useHierarchyCompute(),
    files = useHierarchyFiles(compute)
  const lifecycle = useHierarchyPageLifecycle(projects, saving, confirm)
  const mode = ref('edit'),
    drawing = shallowRef<Drawing | null>(null),
    drawnSignature = ref('')
  const isHistoryOpen = ref(false),
    isNewOpen = ref(false),
    newTitle = ref('未命名层级图'),
    useSample = ref(false)
  watch(saving.projectId, () => {
    mode.value = 'edit'
    drawing.value = null
    isHistoryOpen.value = false
  })
  const busy = computed(
    () => projects.loading.value || compute.busy.value || files.busy.value,
  )
  const status = savingStatus(saving, editor)
  return {
    ...lifecycle,
    toast,
    confirm,
    canEdit,
    editor,
    saving,
    projects,
    compute,
    files,
    mode,
    drawing,
    drawnSignature,
    isHistoryOpen,
    isNewOpen,
    newTitle,
    useSample,
    busy,
    status,
    outdated: previewOutdated(drawing, drawnSignature, editor),
  }
}

/** 编排层级图页面项目切换、排版、出图与导入导出操作的控制器。 */
export class Controller {
  /**
   * 构造层级图页面控制器。
   * @param state 页面聚合响应式状态
   */
  constructor(readonly state: ReturnType<typeof createState>) {}

  /**
   * 安全执行页面操作并在失败时展示错误提示。
   * @param action 待执行的异步或同步操作
   */
  safe = async (action: () => Promise<unknown> | void) => {
    try {
      await action()
    } catch (error) {
      this.state.toast.error(
        error instanceof Error ? error.message : '操作失败',
      )
    }
  }
  /** 在用户确认后重新加载当前项目的服务端版本。 */
  reload = async () => {
    const confirmed = await this.state.confirm.ask({
      title: '重新加载服务器版本？',
      message: '本地未保存修改将被替换。需要保留时，请先导出 JSON 配置。',
      confirmText: '重新加载',
      cancelText: '保留草稿',
      danger: true,
    })
    if (!confirmed) return
    await this.state.projects.reloadCurrent()
    this.state.mode.value = 'edit'
    this.state.drawing.value = null
  }
  /**
   * 打开指定项目并复位为编辑模式。
   * @param id 目标项目标识
   */
  open = async (id: string) => {
    if (this.state.busy.value) return
    await this.state.projects.open(id)
    this.state.mode.value = 'edit'
    this.state.drawing.value = null
  }
  /** 根据当前新建弹窗选项创建空白或示例层级图项目。 */
  create = async () => {
    const document = this.state.useSample.value
      ? clone(SAMPLE)
      : blank(this.state.newTitle.value)
    document.title = this.state.newTitle.value
    await this.state.projects.create(document)
    this.state.isNewOpen.value = false
  }
  /** 将当前编辑文档复制为新项目。 */
  duplicate = async () => {
    this.state.editor.applyDrafts()
    const document = this.state.editor.document.value
    if (!document) return
    await this.state.projects.create({
      ...clone(document),
      title: `${document.title.slice(0, 75)} · 副本`,
    })
  }
  /** 删除当前项目并打开剩余首项或返回列表视图。 */
  remove = async () => {
    if (!(await this.state.projects.remove())) return
    this.state.saving.install(null)
    const first = this.state.projects.items.value[0]
    if (first) await this.state.projects.open(first.id)
    if (!this.state.saving.projectId.value) await this.state.address.showList()
  }
  /** 自动整理当前图文档的画布节点布局并校验期间无冲突变更。 */
  arrange = async () => {
    this.state.editor.applyDrafts()
    const document = this.state.editor.document.value
    if (!document) return
    const projectId = this.state.saving.projectId.value
    const before = signature(document),
      result = await this.state.compute.run({
        action: 'arrange',
        document: clone(document),
      })
    if (projectId !== this.state.saving.projectId.value) return
    if (before !== signature(this.state.editor.document.value)) {
      this.state.toast.warning('整理期间配置已变化，请重新整理')
      return
    }
    const current = this.state.editor.document.value
    if (result?.kind === 'document' && current)
      this.state.editor.commit({
        ...result.document,
        viewport: current.viewport,
      })
  }
  /** 生成当前文档的标准图纸并切换至出图预览模式。 */
  draw = async () => {
    this.state.editor.applyDrafts()
    const document = this.state.editor.document.value
    if (!document) return
    const projectId = this.state.saving.projectId.value
    const before = drawingSignature(document),
      result = await this.state.compute.run({
        action: 'draw',
        document: clone(document),
      })
    if (projectId !== this.state.saving.projectId.value) return
    if (before !== drawingSignature(this.state.editor.document.value)) return
    if (result?.kind === 'drawing') {
      this.state.drawing.value = result.drawing
      this.state.drawnSignature.value = before
      this.state.mode.value = 'drawing'
    }
  }
  /**
   * 应用草稿后按指定格式导出当前图文档。
   * @param format 目标导出格式
   */
  exportFile = async (format: ExportFormat) => {
    this.state.editor.applyDrafts()
    if (this.state.editor.document.value)
      await this.state.files.exportFile(
        format,
        clone(this.state.editor.document.value),
      )
  }
  /** 导出空白 Excel 层级图配置模板。 */
  exportTemplate = () =>
    this.state.files.exportFile('xlsx', blank('层级图导入模板'))

  /**
   * 导入用户选择的配置文件并创建为新项目。
   * @param selected 用户选中的文件列表
   */
  importFiles = async (selected: File[]) => {
    const file = selected[0]
    if (!file) return
    const document = await this.state.files.importFile(file)
    if (document) await this.state.projects.create(document)
  }
  /** 保存当前修改、加载版本历史并打开历史抽屉。 */
  history = async () => {
    await this.state.saving.flush()
    await this.state.projects.loadHistory()
    this.state.isHistoryOpen.value = true
  }
}

/**
 * 判断当前预览图纸是否落后于最新编辑内容。
 * @param drawing 当前渲染的标准图结果
 * @param drawnSignature 生成该图纸时的文档摘要
 * @param editor 当前文档编辑状态
 */
function previewOutdated(
  drawing: ShallowRef<Drawing | null>,
  drawnSignature: Ref<string>,
  editor: ReturnType<typeof useHierarchyDocument>,
) {
  return computed(
    () =>
      drawing.value !== null &&
      drawnSignature.value !== drawingSignature(editor.document.value),
  )
}
