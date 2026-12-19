/** @fileoverview 串行自动保存，保留并发冲突时的本地草稿。 */
import * as api from '@/api/hierarchy'
import type { HierarchyProject } from '@dt/contracts'
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { validate } from './graph'
import { clone, signature } from './mutations'
import type { HierarchyEditor } from './useHierarchyDocument'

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
    /** 自动保存的延时句柄；由 Controller 改写。 */
    timer: undefined as ReturnType<typeof setTimeout> | undefined,
    holder,
    /** 组件已卸载；由 Controller 改写。 */
    disposed: false,
    /** 安装代次；换项目或卸载时递增，阻止旧项目在途保存回写。 */
    generation: 0,
    editor,
    canEdit,
  }
}

export class Controller {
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
  writeChanges = async () => {
    const generation = this.state.generation
    const targetId = this.state.projectId.value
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
