/**
 * @fileoverview 验证样式分栏显示名的映射与回退规则。
 */
import { describe, expect, it } from 'vitest'

import { twin2dCategoryLabel } from '@/pages/Twin2dEditor/scripts/styleCategories'

/** 验证分栏显示名映射与默认回退。 */
describe('分栏显示名', () => {
  /** 验证预置分栏返回对应中文名称。 */
  it('预置库的分栏给中文名', () => {
    expect(twin2dCategoryLabel('source')).toBe('热源')
  })

  /** 验证未登记分栏原样返回输入名称。 */
  it('没登记的分栏原样显示', () => {
    expect(twin2dCategoryLabel('我的分栏')).toBe('我的分栏')
  })

  /** 验证空分栏归类为未分类。 */
  it('没分栏的归「未分类」', () => {
    expect(twin2dCategoryLabel('')).toBe('未分类')
  })

  /** 验证文字标注分栏名不与大纲标注段重名。 */
  it('文字标注那一栏不与大纲的「标注」段同名', () => {
    expect(twin2dCategoryLabel('label')).not.toBe('标注')
  })
})
