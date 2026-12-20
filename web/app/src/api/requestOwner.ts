/** @fileoverview 续期请求绑定发起时的会话主体。 */
/** 请求归属的会话主体快照。 */
export interface RequestOwner {
  readonly token: string | null
  readonly session: string | null
}

/**
 * 判断两个会话主体快照是否归属同一请求主体。
 * @param before 变更前的会话主体快照
 * @param after 变更后的会话主体快照
 */
export function sameRequestOwner(
  before: RequestOwner,
  after: RequestOwner,
): boolean {
  return before.session === null
    ? before.token === after.token
    : before.session === after.session
}
