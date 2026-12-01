/**
 * 区域开闭与重新开售核对。
 *
 * area_notices 记录景区端事实：
 * - temporaryClosure 临时封闭观赏区域（停开条件）
 * - needsInspection  登记待处理的巡护缺项（可引用涉树工单）
 * - inspectAccepted  管理人核对实际接手与工单
 * - openForSale      区域重新开售
 *
 * 重新开售必须同时满足：实际接手已核对、工单已核对、停开条件已解除，
 * 不能只凭巡护工单已领取就把封闭区域重新计入全区票分配。
 */

/** @typedef {import('./store.js').Store} Store */

/**
 * 按区域整理通知时间线（按日期、记录号排序）。
 * @param {Store} store
 * @param {string} area
 */
export function areaTimeline(store, area) {
  return store
    .rows('area_notices')
    .filter(notice => notice.area === area)
    .sort((a, b) => (a.day - b.day) || a.id.localeCompare(b.id))
}

/**
 * 区域在某营业日是否处于可售票状态：
 * 初始开放；遇到 temporaryClosure 封闭，遇到 openForSale 重新开放。
 * @param {Store} store
 * @param {string} area
 * @param {number} day
 */
export function isAreaOpenOn(store, area, day) {
  let open = true
  for (const notice of areaTimeline(store, area)) {
    if (notice.day > day) break
    if (notice.kind === 'temporaryClosure') open = false
    else if (notice.kind === 'openForSale') open = true
  }
  return open
}

/**
 * 区域内全部区域号（来自树木资料）。
 * @param {Store} store
 */
export function allAreas(store) {
  return [...new Set(store.rows('trees').map(tree => tree.area))].sort()
}

/**
 * 某区域登记的待处理巡护缺项。
 * 已被 inspectAccepted 核对过的缺项视为已处理。
 * @param {Store} store
 * @param {string} area
 */
export function pendingGaps(store, area) {
  const verifiedWorks = new Set(
    store
      .rows('area_notices')
      .filter(notice => notice.area === area && notice.kind === 'inspectAccepted' && notice.work)
      .map(notice => notice.work),
  )
  return store
    .rows('area_notices')
    .filter(notice => notice.area === area && notice.kind === 'needsInspection')
    .map(notice => ({
      noticeId: notice.id,
      day: notice.day,
      workId: notice.work,
      resolved: notice.work !== null && verifiedWorks.has(notice.work),
      signedBy: notice.signedBy,
    }))
}

/**
 * 核对一次重新开售是否满足全部前置条件。
 *
 * @param {Store} store
 * @param {string} openNoticeId openForSale 通知记录号
 * @returns {{ ok: boolean, area: string|null, openDay: number|null, checks: object, blockers: string[] }}
 */
export function evaluateReopenGate(store, openNoticeId) {
  const openNotice = store.get('area_notices', openNoticeId)
  const fail = blockers => ({
    ok: false,
    area: openNotice?.area ?? null,
    openDay: openNotice?.day ?? null,
    checks,
    blockers,
  })
  const checks = {
    closureLifted: false,
    handoverVerified: false,
    workOrdersVerified: false,
  }
  if (!openNotice) return fail([`找不到通知 ${openNoticeId}`])
  if (openNotice.kind !== 'openForSale') return fail([`${openNoticeId} 不是重新开售通知`])

  const area = openNotice.area
  const prior = areaTimeline(store, area).filter(notice => notice.day <= openNotice.day)
  const closure = prior.filter(notice => notice.kind === 'temporaryClosure').at(-1)
  if (!closure) return fail(['缺少临时封闭通知，无停开条件可解除'])

  const sinceClosure = prior.filter(notice => notice.day >= closure.day)
  const accepted = sinceClosure.filter(notice => notice.kind === 'inspectAccepted')

  // 停开条件解除：存在重新开售本身对应的核对链，且最近一次封闭后有验收记录。
  checks.closureLifted = accepted.length > 0
  // 实际接手核对：验收通知须能对应到具体工单（实际接管/完成的工作）。
  checks.handoverVerified = accepted.some(notice => notice.work !== null)
  // 工单核对：封闭后登记的每个巡护缺项都被验收过。
  const gaps = pendingGaps(store, area).filter(gap => gap.day >= closure.day && gap.day <= openNotice.day)
  checks.workOrdersVerified = gaps.every(gap => gap.resolved)

  const blockers = []
  if (!checks.closureLifted) blockers.push('停开条件未见解除记录')
  if (!checks.handoverVerified) blockers.push('未见实际接手的核对记录')
  if (!checks.workOrdersVerified) blockers.push('仍有未核对的巡护缺项工单')

  return {
    ok: blockers.length === 0,
    area,
    openDay: openNotice.day,
    checks,
    blockers,
    gapNotices: gaps.map(gap => gap.noticeId),
    acceptedNotices: accepted.map(notice => notice.id),
  }
}
