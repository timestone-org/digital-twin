/** @fileoverview 剪贴板复制在安全上下文与降级路径下的行为测试。 */
import { afterEach, describe, expect, it, vi } from 'vitest'

import { copyText } from '@/utils/clipboard'

/**
 * 临时替换全局剪贴板接口并返回还原句柄。
 * @param api 替代的剪贴板对象，传 undefined 表示不可用
 */
function stubClipboard(api: { writeText: () => Promise<void> } | undefined): {
  restore: () => void
} {
  const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
  Object.defineProperty(navigator, 'clipboard', {
    value: api,
    configurable: true,
  })
  return {
    restore: () => {
      if (original === undefined) {
        Reflect.deleteProperty(navigator, 'clipboard')
      } else {
        Object.defineProperty(navigator, 'clipboard', original)
      }
    },
  }
}

afterEach(() => {
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

/** 验证安全上下文中的剪贴板复制行为。 */
describe('安全上下文里', () => {
  /** 验证优先调用原生剪贴板接口并返回成功。 */
  it('走 navigator.clipboard 并报成功', async () => {
    const writeText = vi.fn<() => Promise<void>>().mockResolvedValue()
    const stub = stubClipboard({ writeText })
    try {
      expect(await copyText('ns=2;s=T1')).toBe(true)
      expect(writeText).toHaveBeenCalledWith('ns=2;s=T1')
    } finally {
      stub.restore()
    }
  })

  /** 验证剪贴板写入被拒绝时自动切换至降级方案。 */
  it('用户拒绝授权时落到退路，而不是直接报失败', async () => {
    const stub = stubClipboard({
      writeText: () => Promise.reject(new Error('denied')),
    })
    const exec = vi.fn().mockReturnValue(true)
    Object.defineProperty(document, 'execCommand', {
      value: exec,
      configurable: true,
    })
    try {
      expect(await copyText('x')).toBe(true)
      expect(exec).toHaveBeenCalledWith('copy')
    } finally {
      stub.restore()
    }
  })
})

/** 验证无原生剪贴板接口时的降级复制与清理行为。 */
describe('⚠ 纯 HTTP 的现场（navigator.clipboard 不存在）', () => {
  /** 验证使用临时输入框和文档复制命令完成文本复制。 */
  it('用离屏 textarea + execCommand 完成复制', async () => {
    const stub = stubClipboard(undefined)
    let seen: string | null = null
    Object.defineProperty(document, 'execCommand', {
      value: () => {
        seen =
          document.body.querySelector('textarea')?.value ??
          '（没找到 textarea）'
        return true
      },
      configurable: true,
    })
    try {
      expect(await copyText('抄这个')).toBe(true)
      expect(seen).toBe('抄这个')
    } finally {
      stub.restore()
    }
  })

  /** 验证复制结束后移除临时输入框节点。 */
  it('复制完把 textarea 收走，不在页面上留残渣', async () => {
    const stub = stubClipboard(undefined)
    Object.defineProperty(document, 'execCommand', {
      value: () => true,
      configurable: true,
    })
    try {
      await copyText('x')
      expect(document.body.querySelector('textarea')).toBeNull()
    } finally {
      stub.restore()
    }
  })

  /** 验证降级复制抛异常时返回失败并仍清理临时输入框。 */
  it('execCommand 抛异常时报失败，让调用方提示手动复制', async () => {
    const stub = stubClipboard(undefined)
    Object.defineProperty(document, 'execCommand', {
      value: () => {
        throw new Error('nope')
      },
      configurable: true,
    })
    try {
      expect(await copyText('x')).toBe(false)
      expect(document.body.querySelector('textarea')).toBeNull()
    } finally {
      stub.restore()
    }
  })

  /** 验证降级复制返回失败标志时如实返回 false。 */
  it('execCommand 返回 false 时如实报失败，不谎报已复制', async () => {
    const stub = stubClipboard(undefined)
    Object.defineProperty(document, 'execCommand', {
      value: () => false,
      configurable: true,
    })
    try {
      expect(await copyText('x')).toBe(false)
    } finally {
      stub.restore()
    }
  })
})
