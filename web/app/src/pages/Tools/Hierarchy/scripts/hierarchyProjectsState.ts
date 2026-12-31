/** @fileoverview 项目列表、切换、导入和历史恢复的页面状态。 */
import * as api from '@/api/hierarchy'
import { useRacedFetch } from '@/composables/useRacedFetch'
import type { HierarchyVersion } from '@dt/contracts'
import { useConfirm, useToast } from '@dt/ui'
import { computed, onBeforeUnmount, ref, shallowRef } from 'vue'
import type { GraphDocument } from './types'
import { useHierarchyProjectList } from './useHierarchyProjectList'
import type { useHierarchySaving } from './useHierarchySaving'

/** 打开项目时的可选控制项。 */
interface ProjectOpenOptions {
  saveCurrent?: boolean
  onError?: (error: unknown) => void
}

/**
 * 创建项目列表、详情切换与历史版本的响应式状态。
 * @param saving 自动保存控制句柄
 */
export function createState(saving: ReturnType<typeof useHierarchySaving>) {
  const versions = shallowRef<HierarchyVersion[]>([])
  const reading = ref(false),
    writing = ref(false)
  const loading = computed(() => reading.value || writing.value)
  const error = ref('')
  const projectRequest = useRacedFetch()
  const historyRequest = useRacedFetch()
  const confirm = useConfirm()
  const toast = useToast()
  /**
   * 记录项目读取或操作失败的错误信息。
   * @param caught 捕获到的异常对象
   */
  const fail = (caught: unknown) => {
    error.value = caught instanceof Error ? caught.message : '读取失败'
  }
  const list = useHierarchyProjectList(saving.savedProject, fail, () => {
    error.value = ''
  })
  return {
    ...list,
    versions,
    reading,
    writing,
    loading,
    error,
    projectRequest,
    historyRequest,
    confirm,
    toast,
    alive: true,
    fail,
    saving,
  }
}

/** 管理层级图项目打开、增删、重载与版本恢复的控制器。 */
export class Controller {
  /**
   * 绑定项目状态并注册卸载时的请求取消清理。
   * @param state 项目管理响应式状态
   */
  constructor(readonly state: ReturnType<typeof createState>) {
    onBeforeUnmount(() => {
      this.state.alive = false
      this.state.projectRequest.cancel()
      this.state.historyRequest.cancel()
    })
  }
  /** 判断当前是否存在未落盘、保存中或保存失败的草稿。 */
  hasPendingDraft = (): boolean =>
    this.state.saving.dirty.value ||
    this.state.saving.saving.value ||
    Boolean(this.state.saving.error.value)
  /**
   * 尝试保存当前未保存修改；保存失败或已处于错误态时询问用户是否放弃修改继续操作。
   * @param actionLabel 当前动作名称
   */
  flushOrDiscard = async (actionLabel: string): Promise<boolean> => {
    if (!this.hasPendingDraft()) return true
    if (!this.state.saving.error.value) {
      try {
        await this.state.saving.flush()
        return true
      } catch {
        if (!this.state.alive) return false
      }
    }
    return this.state.confirm.ask({
      title: '当前层级图尚未保存',
      message: `当前草稿无法保存，继续${actionLabel}将放弃未保存的本地修改。如需保留，请先取消并导出 JSON 配置。`,
      confirmText: `放弃修改并${actionLabel}`,
      cancelText: '保留草稿',
      danger: true,
    })
  }
  /**
   * 打开指定项目并按需先保存当前修改。
   * @param id 目标项目标识
   * @param options 打开项目时的控制选项
   */
  open = async (id: string, options: ProjectOpenOptions = {}) => {
    if (!this.state.alive || this.state.writing.value) return
    if (options.saveCurrent !== false && this.hasPendingDraft()) {
      if (!(await this.flushOrDiscard('切换项目'))) return
      if (!this.state.alive || this.state.writing.value) return
    }
    this.state.reading.value = true
    await this.state.projectRequest.run(
      (signal) => api.getProject(id, signal),
      {
        ok: (project) => {
          this.state.saving.install(project)
          this.state.error.value = ''
        },
        fail: options.onError ?? this.state.fail,
        settled: () => {
          if (this.state.alive) this.state.reading.value = false
        },
      },
    )
  }
  /** 取消正在进行的项目读取请求并复位加载状态。 */
  cancelRead = () => {
    this.state.projectRequest.cancel()
    this.state.reading.value = false
  }
  /** 重新从服务端拉取当前项目内容。 */
  reloadCurrent = async () => {
    if (
      !this.state.alive ||
      this.state.loading.value ||
      this.state.saving.saving.value
    )
      return
    const id = this.state.saving.projectId.value
    this.state.reading.value = true
    await this.state.projectRequest.run(
      (signal) => api.getProject(id, signal),
      {
        ok: (project) => {
          this.state.saving.install(project)
          this.state.error.value = ''
        },
        fail: this.state.fail,
        settled: () => {
          this.state.reading.value = false
        },
      },
    )
  }
  /**
   * 创建新项目并在成功后载入该文档与刷新列表。
   * @param document 新项目的初始图文档
   */
  create = async (document: GraphDocument) => {
    if (!this.state.alive) return
    if (this.state.loading.value) return
    this.state.writing.value = true
    this.state.projectRequest.cancel()
    try {
      if (!(await this.flushOrDiscard('新建项目'))) return
      if (!this.state.alive) return
      const project = await api.createProject(document)
      if (this.state.alive) {
        this.state.saving.install(project)
        this.state.page.value = 1
        await this.state.refresh()
        this.state.toast.success(`已创建项目「${project.title}」`)
      }
    } finally {
      if (this.state.alive) this.state.writing.value = false
    }
  }
  /** 经用户确认后删除当前项目并刷新项目列表。 */
  remove = async () => {
    if (this.state.loading.value || !this.state.alive) return false
    const id = this.state.saving.projectId.value
    const title =
      this.state.saving.savedProject.value?.title.trim() ||
      this.state.items.value.find((item) => item.id === id)?.title.trim() ||
      ''
    const label = title ? `「${title}」` : '当前层级图项目'
    this.state.writing.value = true
    try {
      const confirmed = await this.state.confirm.ask({
        title: title ? `删除层级图项目「${title}」？` : '删除层级图项目？',
        message: `${label}与其保存版本将一并删除。需要保留时请先导出 JSON 或 Excel 配置。`,
        confirmText: '删除项目',
        danger: true,
      })
      if (!confirmed || !this.state.alive) return false
      if (id !== this.state.saving.projectId.value) return false
      await api.deleteProject(id)
      await this.state.refresh()
      this.state.toast.success(title ? `已删除项目「${title}」` : '项目已删除')
      return true
    } finally {
      if (this.state.alive) this.state.writing.value = false
    }
  }
  /** 加载当前项目的历史保存版本列表。 */
  loadHistory = async () => {
    if (!this.state.alive) return
    this.state.versions.value = []
    await this.state.historyRequest.run(
      (signal) => api.history(this.state.saving.projectId.value, signal),
      {
        ok: (result) => {
          this.state.versions.value = result.items
        },
        fail: this.state.fail,
        settled: () => undefined,
      },
    )
  }
  /**
   * 经用户确认后将当前项目恢复至指定历史版本。
   * @param target 目标版本号
   */
  restore = async (target: number) => {
    if (!this.state.alive || this.state.loading.value) return
    const id = this.state.saving.projectId.value
    this.state.writing.value = true
    try {
      const confirmed = await this.state.confirm.ask({
        title: '恢复保存版本？',
        message:
          '当前修改会先保存，恢复后生成新版本。可以再次从历史中恢复当前内容。',
        confirmText: '恢复版本',
      })
      if (!confirmed || !this.state.alive) return
      await this.state.saving.flush()
      if (!this.state.alive || id !== this.state.saving.projectId.value) return
      const project = await api.restoreProject(
        id,
        this.state.saving.revision.value,
        target,
      )
      if (this.state.alive) {
        this.state.saving.install(project)
        await this.state.refresh()
        await this.loadHistory()
        this.state.toast.success(`已恢复至第 ${target} 版`)
        return true
      }
    } finally {
      if (this.state.alive) this.state.writing.value = false
    }
  }
}
