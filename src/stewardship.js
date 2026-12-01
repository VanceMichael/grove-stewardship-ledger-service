/**
 * 巡护工单与代养义务。
 *
 * 事件语义：
 * - assigned            按区域/树编号/日期指派，产生养护义务
 * - temporarilyAccepted 临时封闭观赏区期间邻居代为养护（临时接管）
 * - completed           交回并经管理人核对（area_notices 引用该工单）
 * - evidenceRejected    退回的涉树工单，不算履约，不计工钱
 *
 * 临时接管且交回时核对过的工作，工钱计给实际做的人（steward），
 * 而不是原受益户（household）。
 */

/** @typedef {import('./store.js').Store} Store */

/**
 * 与某工单关联的开闭/验收通知。
 * @param {Store} store
 * @param {string} workId
 */
export function noticesForWork(store, workId) {
  return store.rows('area_notices').filter(notice => notice.work === workId)
}

/**
 * 解析一条工单的履约状态与应得工钱。
 *
 * 判定规则：
 * 1. evidenceRejected 一律不算履约，payableCents = 0；
 * 2. completed 且存在 inspectAccepted 核对通知的，算履约；
 * 3. temporarilyAccepted 只有在被后续 inspectAccepted 通知核对过，
 *    才把工钱计给实际接管的 steward；
 * 4. 其余状态视为仍在核对（inReview），暂不兑付。
 *
 * @param {Store} store
 * @param {string} workId
 */
export function resolveWork(store, workId) {
  const work = store.get('stewardship', workId)
  if (!work) return null
  const notices = noticesForWork(store, workId)
  const verified = notices.some(notice => notice.kind === 'inspectAccepted')
  const rejected = work.event === 'evidenceRejected'

  let status
  if (rejected) status = 'rejected'
  else if (work.event === 'completed' && verified) status = 'payable'
  else if (work.event === 'temporarilyAccepted' && verified) status = 'payable'
  else status = 'inReview'

  // 有核对才可能计酬；退回工单即使被通知引用也不计酬。
  const payableCents = status === 'payable' ? work.cents : 0
  // 计给实际做的人：临时接管场景下 steward 与受益户不同。
  const payee = status === 'payable' ? work.steward : null

  return {
    workId: work.id,
    tree: work.tree,
    area: store.treeArea(work.tree),
    day: work.day,
    beneficiaryHousehold: work.household,
    steward: work.steward,
    event: work.event,
    status,
    verified,
    payableCents,
    payee,
    basis: notices.map(notice => notice.id),
    rejected,
  }
}

/**
 * 某棵树在某营业日的养护义务承担方（按区域、树编号、日期指派）。
 * 已被退回的指派不构成有效义务，仍由最近一次有效指派方承担。
 * @param {Store} store
 * @param {string} treeId
 * @param {number} day
 */
export function obligationOn(store, treeId, day) {
  const candidates = store
    .rows('stewardship')
    .filter(work => work.tree === treeId && work.day <= day && work.event !== 'evidenceRejected')
    .sort((a, b) => (a.day - b.day) || a.id.localeCompare(b.id))
  const latest = candidates.at(-1)
  if (!latest) return null
  return {
    workId: latest.id,
    tree: treeId,
    area: store.treeArea(treeId),
    day: latest.day,
    steward: latest.steward,
    event: latest.event,
    note: latest.event === 'temporarilyAccepted' ? '临时接管期间由实际接管方养护' : '指派养护',
  }
}

/**
 * 某巡护队（实际承担者）名下全部工单的解析结果。
 * @param {Store} store
 * @param {string} steward
 */
export function worksBySteward(store, steward) {
  return store
    .rows('stewardship')
    .filter(work => work.steward === steward)
    .map(work => resolveWork(store, work.id))
}

/**
 * 某受益户名下工单（义务归属视角，区别于实际领取工钱的 steward）。
 * @param {Store} store
 * @param {string} household
 */
export function worksByHousehold(store, household) {
  return store
    .rows('stewardship')
    .filter(work => work.household === household)
    .map(work => resolveWork(store, work.id))
}

/**
 * 已确认可兑付的代养工钱汇总，按实际承担者分组。
 * @param {Store} store
 */
export function payableWages(store) {
  const bySteward = new Map()
  for (const work of store.rows('stewardship')) {
    const resolved = resolveWork(store, work.id)
    if (resolved.status !== 'payable') continue
    const entry = bySteward.get(resolved.payee) ?? { steward: resolved.payee, cents: 0, workIds: [] }
    entry.cents += resolved.payableCents
    entry.workIds.push(work.id)
    bySteward.set(resolved.payee, entry)
  }
  return [...bySteward.values()].sort((a, b) => a.steward.localeCompare(b.steward))
}
