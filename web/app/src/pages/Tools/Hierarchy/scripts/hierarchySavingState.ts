/** @fileoverview 串行自动保存，保留并发冲突时的本地草稿。 */
import * as api from '@/api/hierarchy'
import type { HierarchyProject } from '@dt/contracts'
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { validate } from './graph'
import { clone, signature } from './mutations'
import type { HierarchyEditor } from './useHierarchyDocument'

/**
 * 创建串行自动保存所需的响应式状态与并发控制容器。
 * @param editor 当前图文档编辑状态
 * @param canEdit 判断当前用户是否具备编辑权限
 */
export function createState(editor: HierarchyEditor, canEdit: () => boolean) {
  const savedProject = shallowRef<HierarchyProject | null>(null)
  const projectId = ref(''),
    revision = ref(0),
    savedSignature = ref('')
  const saving = ref(false),
    error = ref('')
  const dirty = computed(
    () =>
      canEdit() &&
      (editor.hasDrafts.value ||
        (signature(editor.document.value) !== savedSignature.value &&
          editor.document.value !== null)),
  )
  const holder: { running: Promise<void> | null } = { running: null }
  return {
    savedProject,
    projectId,
    revision,
    savedSignature,
    saving,
    error,
    dirty,
    timer: undefined as ReturnType<typeof setTimeout> | undefined,
    holder,
    disposed: false,
    generation: 0,
    editor,
    canEdit,
  }
}

/** 管理图文档自动保存与手动提交的控制器。 */
export class Controller {
  /**
   * 绑定保存状态并注册文档监听与卸载清理。
   * @param state 自动保存响应式状态
   */
  constructor(readonly state: ReturnType<typeof createState>) {
    watch(this.state.editor.document, () => {
      clearTimeout(this.state.timer)
      if (
        this.state.canEdit() &&
        this.state.dirty.value &&
        !this.state.error.value &&
        !this.state.saving.value
      )
        this.state.timer = setTimeout(() => {
          void this.flush().catch(() => undefined)
        }, 900)
    })
    onBeforeUnmount(() => {
      this.state.disposed = true
      this.state.generation += 1
      clearTimeout(this.state.timer)
    })
  }
  /**
   * 载入项目基线并重置保存状态与并发代次。
   * @param project 待载入的项目详情或空值
   */
  install = (project: HierarchyProject | null) => {
    this.state.generation += 1
    clearTimeout(this.state.timer)
    this.state.holder.running = null
    this.state.saving.value = false
    this.state.savedProject.value = project
    this.state.projectId.value = project?.id ?? ''
    this.state.revision.value = project?.revision ?? 0
    this.state.savedSignature.value = signature(project?.document ?? null)
    this.state.editor.install(project?.document ?? null)
    this.state.error.value = ''
  }
  /** 循环提交当前项目尚未保存的最新文档快照。 */
  writeChanges = async () => {
    const generation = this.state.generation
    const targetId = this.state.projectId.value
    /** 判断当前保存任务是否仍归属于活跃且未切换的项目实例。 */
    const isCurrent = () =>
      !this.state.disposed &&
      this.state.generation === generation &&
      this.state.projectId.value === targetId
    if (!isCurrent() || targetId === '') return
    this.state.saving.value = true
    try {
      while (
        isCurrent() &&
        this.state.editor.document.value &&
        signature(this.state.editor.document.value) !==
          this.state.savedSignature.value
      ) {
        const snapshot = validate(clone(this.state.editor.document.value))
        this.state.editor.commit(snapshot, false)
        const result = await api.saveProject(
          targetId,
          this.state.revision.value,
          snapshot,
        )
        if (!isCurrent()) return
        this.state.savedProject.value = result
        this.state.revision.value = result.revision
        this.state.savedSignature.value = signature(snapshot)
      }
      if (isCurrent()) this.state.error.value = ''
    } catch (caught) {
      if (!isCurrent()) return
      clearTimeout(this.state.timer)
      this.state.error.value =
        caught instanceof Error ? caught.message : '保存失败'
      throw caught
    } finally {
      if (isCurrent()) this.state.saving.value = false
    }
  }
  /** 立即应用草稿并串行刷新全部未保存修改。 */
  flush = async () => {
    clearTimeout(this.state.timer)
    if (!this.state.canEdit()) return
    this.state.editor.applyDrafts()
    if (this.state.holder.running) return this.state.holder.running
    const run = this.writeChanges().finally(() => {
      if (this.state.holder.running === run) this.state.holder.running = null
    })
    this.state.holder.running = run
    return run
  }
}
