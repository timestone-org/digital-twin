/** @fileoverview 模型种类的界面名称。 */
// 模型种类界面显示名称
export const MODEL_KIND_LABELS: Readonly<Record<string, string>> = {
  chat: '对话',
  embedding: '嵌入',
  rerank: '重排',
  parser: '文档解析',
  asr: '语音识别',
}
