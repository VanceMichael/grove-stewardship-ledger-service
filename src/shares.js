/**
 * 按日份额：份额属于“确认时有效”的受益户。
 * 家庭拆户（新份额行）自集体确认日 confirmed 起改变归属，
 * 确认之前即使 from 已到也不生效。
 */

/**
 * 一条份额在某营业日是否有效：区间左闭右开，且已被集体确认。
 * @param {{ from: number, to: number, confirmed: number }} share
 * @param {number} day
 */
export function shareEffectiveOn(share, day) {
  return Math.max(share.from, share.confirmed) <= day && day < share.to
}

/**
 * 份额行的实际生效窗口（左闭右开）；确认晚于起始日时窗口收窄。
 * 若确认日已晚于窗口结束，from >= to，effective=false 表示整段未生效。
 * @param {{ from: number, to: number, confirmed: number }} share
 * @returns {{ from: number, to: number, effective: boolean }}
 */
export function effectiveWindow(share) {
  const from = Math.max(share.from, share.confirmed)
  return { from, to: share.to, effective: from < share.to }
}

/**
 * 某棵树在某营业日的有效受益户份额（bps）。
 * 同日可能存在多户；合计不足 10000 的部分属于“尚未确认归属”的待核对款。
 * @param {import('./store.js').Store} store
 * @param {string} treeId
 * @param {number} day
 * @returns {{ household: string, shareBps: number, source: string }[]}
 */
export function effectiveSharesOn(store, treeId, day) {
  return store
    .rows('household_shares')
    .filter(share => share.tree === treeId && shareEffectiveOn(share, day))
    .map(share => ({
      household: share.household,
      shareBps: share.shareBps,
      source: share.id,
    }))
}

/**
 * 某户在某棵树上的份额时间线，标注每条记录是否已到确认日。
 * 村民换巡护人后查“自己还能领哪部分”时使用。
 * @param {import('./store.js').Store} store
 * @param {string} treeId
 * @param {string} household
 */
export function householdTimeline(store, treeId, household) {
  return store
    .rows('household_shares')
    .filter(share => share.tree === treeId && share.household === household)
    .map(share => ({
      shareId: share.id,
      tree: share.tree,
      shareBps: share.shareBps,
      claimed: { from: share.from, to: share.to },
      confirmedDay: share.confirmed,
      effective: effectiveWindow(share),
      pending: share.confirmed > share.from,
    }))
}

/**
 * 截止某确认日仍未生效的拆户资料：用于月结时识别“迟到的拆户权属资料”。
 * @param {import('./store.js').Store} store
 * @param {number} cutoffDay
 */
export function lateSplitsAt(store, cutoffDay) {
  return store
    .rows('household_shares')
    .filter(share => share.confirmed > cutoffDay)
    .map(share => ({
      shareId: share.id,
      tree: share.tree,
      household: share.household,
      claimedFrom: share.from,
      confirmedDay: share.confirmed,
      note: '确认日晚于月结日，不能改动已确认分配',
    }))
}
