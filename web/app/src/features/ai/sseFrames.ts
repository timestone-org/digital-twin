/** @fileoverview 将任意切分的助手事件流文本增量解析为完整事件帧。 */

/** 单个解析完成的助手事件帧。 */
export interface AssistantFrame {
  name: string
  data: Record<string, unknown>
}

/** 增量事件帧读取器接口。 */
export interface FrameReader {
  /** 写入文本片段并返回本次解析完成的事件帧。 */
  push: (chunk: string) => AssistantFrame[]
  /** 结束输入并返回残留的完整事件帧。 */
  flush: () => AssistantFrame[]
  /** 获取因载荷无效被跳过的帧数。 */
  skipped: () => number
}

const FRAME_SEPARATOR = '\n\n' // 事件帧分隔符
const EVENT_PREFIX = 'event: ' // 事件名字段前缀
const DATA_PREFIX = 'data: ' // 数据字段前缀

/** 创建独立的事件帧读取器实例。 */
export function createFrameReader(): FrameReader {
  let buffer = ''
  let skipped = 0

  /**
   * 解析单个事件文本块为事件帧。
   * @param block 单个事件文本块
   */
  function parse(block: string): AssistantFrame | null {
    let name = ''
    let payload = ''
    for (const line of block.split('\n')) {
      if (line.startsWith(EVENT_PREFIX)) name = line.slice(EVENT_PREFIX.length)
      if (line.startsWith(DATA_PREFIX)) payload = line.slice(DATA_PREFIX.length)
    }
    if (name === '' || payload === '') return null
    const data = readObject(payload)
    if (data === null) {
      skipped += 1
      return null
    }
    return { name, data }
  }

  /** 提取当前输入中已完整到达的全部事件帧。 */
  function drain(): AssistantFrame[] {
    const found: AssistantFrame[] = []
    let cut = buffer.indexOf(FRAME_SEPARATOR)
    while (cut !== -1) {
      const frame = parse(buffer.slice(0, cut))
      if (frame !== null) found.push(frame)
      buffer = buffer.slice(cut + FRAME_SEPARATOR.length)
      cut = buffer.indexOf(FRAME_SEPARATOR)
    }
    return found
  }

  return {
    /**
     * 写入文本片段并返回本次解析完成的事件帧。
     * @param chunk 输入文本片段
     */
    push(chunk: string): AssistantFrame[] {
      buffer += chunk
      return drain()
    },
    /** 结束输入并返回残留的完整事件帧。 */
    flush(): AssistantFrame[] {
      const rest = buffer.trim()
      buffer = ''
      if (rest === '') return []
      const frame = parse(rest)
      return frame === null ? [] : [frame]
    },
    /** 获取因载荷无效被跳过的帧数。 */
    skipped(): number {
      return skipped
    },
  }
}

/**
 * 将事件载荷文本解析为普通对象；无效时返回 null。
 * @param payload 原始载荷文本
 */
function readObject(payload: string): Record<string, unknown> | null {
  try {
    const body: unknown = JSON.parse(payload)
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      return null
    }
    return { ...body }
  } catch {
    return null
  }
}
