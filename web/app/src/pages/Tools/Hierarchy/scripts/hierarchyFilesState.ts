/** @fileoverview 导入为新项目，导出始终使用当前完整配置。 */
import { useToast } from '@dt/ui'
import { ref } from 'vue'
import {
  download,
  filename,
  pngBlob,
  printDrawing,
  svgBlob,
} from './exportDrawing'
import { object, validate } from './graph'
import type { Drawing, ExportFormat, GraphDocument } from './types'
import type { useHierarchyCompute } from './useHierarchyCompute'

/**
 * 创建文件导入导出功能的响应式状态。
 * @param compute 图纸计算与转换控制句柄
 */
export function createState(compute: ReturnType<typeof useHierarchyCompute>) {
  const busy = ref(false)
  const toast = useToast()
  return { busy, toast, compute }
}

/** 协调层级图配置导入与多格式图纸导出的控制器。 */
export class Controller {
  /**
   * 构造文件导入导出控制器。
   * @param state 文件操作响应式状态
   */
  constructor(readonly state: ReturnType<typeof createState>) {}
  /**
   * 解析并校验用户选择的 JSON 或 Excel 配置文件。
   * @param file 待导入的本地文件
   */
  importFile = async (file: File): Promise<GraphDocument | null> => {
    if (file.size > 5000000) throw new Error('配置文件不能超过 5 MB')
    if (file.name.toLowerCase().endsWith('.xlsx')) {
      const result = await this.state.compute.run({
        action: 'excel-import',
        buffer: await file.arrayBuffer(),
      })
      return result?.kind === 'document' ? result.document : null
    }
    if (!file.name.toLowerCase().endsWith('.json'))
      throw new Error('请选择 .json 或 .xlsx 配置文件')
    const input: unknown = JSON.parse(await file.text())
    const record = object(input)
    return validate(
      record['format'] === 'layerflow.project' ? record['document'] : input,
    )
  }
  /**
   * 按指定格式导出当前图文档并管理导出忙状态。
   * @param format 目标导出格式
   * @param document 待导出的层级图文档
   */
  exportFile = async (format: ExportFormat, document: GraphDocument) => {
    if (this.state.busy.value) return
    const target = format === 'pdf' ? window.open('', '_blank') : null
    if (format === 'pdf' && !target)
      throw new Error('请允许打开打印窗口，再导出 PDF')
    if (target) target.opener = null
    this.state.busy.value = true
    try {
      await this.exportContent(format, validate(document), target)
    } catch (error) {
      target?.close()
      throw error
    } finally {
      this.state.busy.value = false
    }
  }
  /**
   * 根据目标格式生成配置或图纸数据并触发导出。
   * @param format 目标导出格式
   * @param document 已校验的层级图文档
   * @param target 打印 PDF 时使用的目标窗口
   */
  exportContent = async (
    format: ExportFormat,
    document: GraphDocument,
    target: Window | null,
  ) => {
    const name = filename(document.title)
    if (format === 'json') {
      download(
        new Blob(
          [
            JSON.stringify(
              { format: 'layerflow.project', schemaVersion: 1, document },
              null,
              2,
            ),
          ],
          { type: 'application/json' },
        ),
        `${name}.layerflow.json`,
      )
      return
    }
    const result = await this.state.compute.run({
      action: format === 'xlsx' ? 'excel-export' : 'draw',
      document,
    })
    if (result?.kind === 'xlsx')
      download(
        new Blob([result.buffer], {
          type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        }),
        `${name}.xlsx`,
      )
    else if (result?.kind === 'drawing') {
      await this.exportImage(format, result.drawing, document.title, target)
    } else {
      target?.close()
      if (this.state.compute.error.value)
        throw new Error(this.state.compute.error.value)
    }
  }
  /**
   * 将生成的标准图导出为 SVG、PNG 或发起矢量 PDF 打印。
   * @param format 目标图像或打印格式
   * @param drawing 标准图渲染结果
   * @param title 文档标题
   * @param target 打印 PDF 时使用的目标窗口
   */
  exportImage = async (
    format: ExportFormat,
    drawing: Drawing,
    title: string,
    target: Window | null,
  ) => {
    const name = filename(title)
    if (format === 'svg') download(svgBlob(drawing), `${name}.svg`)
    if (format === 'png') download(await pngBlob(drawing), `${name}.png`)
    if (format === 'pdf' && target) {
      await printDrawing(target, drawing, title)
      this.state.toast.info('在打印对话框选择“保存为 PDF”，可保留完整矢量图纸')
    }
  }
}
