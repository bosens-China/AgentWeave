export function resolveCandidateById<
  T extends { id: string; resource?: { kind: string; id: string } },
>(items: Iterable<T>, rawId: unknown): T {
  const id = typeof rawId === 'string' ? rawId.trim() : ''
  const list = [...items]
  if (!id) throw new Error('所选资源已失效，请重新扫描')
  const exact = list.find((item) => item.id === id)
  if (exact) return exact
  if (id.length >= 6) {
    const matches = list.filter((item) => item.id.startsWith(id))
    if (matches.length === 1) return matches[0]
    if (matches.length > 1) {
      throw new Error(`标识前缀「${id}」匹配到多个资源，请提供更长前缀`)
    }
  }
  const lower = id.toLowerCase()
  const byKey = list.filter(
    (item) =>
      item.resource &&
      `${item.resource.kind}:${item.resource.id}`.toLowerCase() === lower,
  )
  if (byKey.length === 1) return byKey[0]
  if (byKey.length > 1) {
    throw new Error(
      `资源键「${id}」匹配到多个候选版本，请使用前 8 位 ID：${byKey.map((m) => m.id.slice(0, 8)).join('、')}`,
    )
  }
  const byResourceId = list.filter(
    (item) => item.resource && item.resource.id.toLowerCase() === lower,
  )
  if (byResourceId.length === 1) return byResourceId[0]
  if (byResourceId.length > 1) {
    throw new Error(
      `资源名称「${id}」匹配到多个候选版本，请使用前 8 位 ID：${byResourceId.map((m) => m.id.slice(0, 8)).join('、')}`,
    )
  }
  const hints = list
    .slice(0, 5)
    .map((item) =>
      item.resource
        ? `${item.id.slice(0, 8)} (${item.resource.kind}:${item.resource.id})`
        : item.id.slice(0, 8),
    )
  throw new Error(
    hints.length
      ? `未找到候选项「${id}」，可选：${hints.join('、')}；若来源已更新请重新扫描`
      : '所选资源已失效，请重新扫描',
  )
}
