/** @fileoverview 验证模型详情中后处理规则文本格式化功能。 */
import { describe, expect, it } from 'vitest'

import { postprocessText } from '@/pages/Modeling/Models/scripts/postprocessText'

/** 后处理规则文本格式化功能测试集合。 */
describe('postprocessText', () => {
  /** 验证限幅规则同时展示上下限并在缺失端显示为空。 */
  it('限幅说清两端，没设的那一端写空', () => {
    expect(
      postprocessText({
        operator: 'clamp_prediction',
        label: '预测限幅',
        config: { lower: 0, upper: null },
      }),
    ).toBe('预测限幅：下限 0，上限 空')
  })

  /** 验证条件替换规则将比较运算转换为中文描述。 */
  it('条件替换把运算译成中文', () => {
    expect(
      postprocessText({
        operator: 'replace_prediction',
        label: '预测条件替换',
        config: { op: 'lt', threshold: 5, value: 0 },
      }),
    ).toBe('预测条件替换：小于 5 时取 0')
  })

  /** 验证取整规则正确输出小数位数与取整方式。 */
  it('取整说清位数与方式', () => {
    expect(
      postprocessText({
        operator: 'round_prediction',
        label: '预测取整',
        config: { decimals: 2, mode: 'floor' },
      }),
    ).toBe('预测取整：保留 2 位小数，向下取整')
  })

  /** 验证未知算子回退为原始显示名称。 */
  it('不认识的算子退回名字', () => {
    expect(
      postprocessText({ operator: 'later', label: '将来的', config: {} }),
    ).toBe('将来的')
  })
})
