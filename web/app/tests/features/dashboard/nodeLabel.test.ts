/** @fileoverview 节点显示名回落与别名写入行为的单元测试。 */
import { describe, expect, it } from 'vitest'
import type { ModuleManifest } from '@dt/contracts'

import {
  NODE_LABEL_KEY,
  configWithLabel,
  nodeLabelOf,
} from '@/features/dashboard/nodeLabel'

// 测试用文本块模块清单
const MANIFEST: ModuleManifest = {
  type: 'text-block',
  displayName: '文本块',
  category: '装饰',
  defaultSize: { width: 320, height: 72 },
  configSchema: [],
  bindings: [],
  component: () => Promise.resolve({ default: { name: 'stub' } }),
}

/**
 * 按模块类型查询测试清单。
 * @param type 模块类型标识
 */
const getManifest = (type: string): ModuleManifest | undefined =>
  type === 'text-block' ? MANIFEST : undefined

/** 验证节点显示名的优先级与回落规则。 */
describe('显示名回落链', () => {
  /** 验证显示名按别名、displayName、type 顺序回落。 */
  it('别名 > displayName > type', () => {
    expect(
      nodeLabelOf(
        { moduleType: 'text-block', configJson: { [NODE_LABEL_KEY]: '标语' } },
        getManifest,
      ),
    ).toBe('标语')
    expect(
      nodeLabelOf({ moduleType: 'text-block', configJson: {} }, getManifest),
    ).toBe('文本块')
    expect(
      nodeLabelOf({ moduleType: 'unknown', configJson: {} }, getManifest),
    ).toBe('unknown')
  })

  /** 验证全空白别名视同未设置并继续回落。 */
  it('全空白别名视同未设置', () => {
    expect(
      nodeLabelOf(
        { moduleType: 'text-block', configJson: { [NODE_LABEL_KEY]: '   ' } },
        getManifest,
      ),
    ).toBe('文本块')
  })

  /** 验证未设置别名时从文本字段提取摘要附加到显示名后。 */
  it('未起别名时从 title / label / text 抽短摘要拼到显示名后', () => {
    expect(
      nodeLabelOf(
        { moduleType: 'text-block', configJson: { title: ' 温度监控 ' } },
        getManifest,
      ),
    ).toBe('文本块 · 温度监控')
    expect(
      nodeLabelOf(
        { moduleType: 'text-block', configJson: { label: 'K1' } },
        getManifest,
      ),
    ).toBe('文本块 · K1')
    expect(
      nodeLabelOf(
        { moduleType: 'text-block', configJson: { text: '河北\n  保定' } },
        getManifest,
      ),
    ).toBe('文本块 · 河北 保定')
  })

  /** 验证超长摘要截断且避免与模块名重复拼接。 */
  it('超长摘要截断到 16 字，且与模块名相同时不重复拼接', () => {
    expect(
      nodeLabelOf(
        {
          moduleType: 'text-block',
          configJson: { title: '这是一段超过十六个字的很长标题文字' },
        },
        getManifest,
      ),
    ).toBe('文本块 · 这是一段超过十六个字的很长标题文…')
    expect(
      nodeLabelOf(
        { moduleType: 'text-block', configJson: { title: '文本块' } },
        getManifest,
      ),
    ).toBe('文本块')
    expect(
      nodeLabelOf(
        { moduleType: 'text-block', configJson: { title: 123, label: '   ' } },
        getManifest,
      ),
    ).toBe('文本块')
  })
})

/** 验证节点别名写入与清除行为。 */
describe('别名写入', () => {
  /** 验证写入别名时保留其余配置字段。 */
  it('设置别名保留其余键', () => {
    const next = configWithLabel(
      { moduleType: 'text-block', configJson: { title: 'x' } },
      '大标题',
    )
    expect(next).toEqual({ title: 'x', [NODE_LABEL_KEY]: '大标题' })
  })

  /** 验证空白别名会移除别名键而非写入空串。 */
  it('空白 = 删键，不存空串', () => {
    const next = configWithLabel(
      {
        moduleType: 'text-block',
        configJson: { title: 'x', [NODE_LABEL_KEY]: '旧名' },
      },
      '  ',
    )
    expect(next).toEqual({ title: 'x' })
  })

  /** 验证别名未发生变化时返回 null。 */
  it('未变化返回 null', () => {
    expect(
      configWithLabel(
        { moduleType: 'text-block', configJson: { [NODE_LABEL_KEY]: '同名' } },
        ' 同名 ',
      ),
    ).toBeNull()
    expect(
      configWithLabel({ moduleType: 'text-block', configJson: {} }, ''),
    ).toBeNull()
  })
})
