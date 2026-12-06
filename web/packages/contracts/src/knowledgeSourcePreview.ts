/** @fileoverview 由知识库 OpenAPI 生成的平台来源试读契约。 */

export interface PlatformSourceConfig {
  id_field?: string
  page_param?: string
  path: string
  size_param?: string
  title_field?: string
}

export interface PlatformSourcePreviewSample {
  id: string
  is_title_fallback: boolean
  title: string
}

export interface PlatformSourcePreview {
  sample: PlatformSourcePreviewSample | null
}
