/**
 * 角色视图：同一套规则结果，按辖域裁剪可见范围。
 *
 * - village   村集体：全量变更依据、份额与月结
 * - finance   景区出账人：票款核对到发放批次、跨期差额追溯
 * - manager   管理人：区域重新开售核对
 * - household 住户：只查自家的份额、代养工钱和仍在核对的款
 */

import { householdTimeline, effectiveSharesOn } from './shares.js'
import { worksByHousehold, worksBySteward, obligationOn, resolveWork } from './stewardship.js'
import { evaluateReopenGate, pendingGaps, isAreaOpenOn } from './notices.js'

/**
 * 村集体视图：变更依据可查（含迟到材料、冻结项、工单核对链）。
 * @param {import('./store.js').Store} store
 * @param {object[]} closures settleAll 的结果
 */
export function villageView(store, closures) {
  return {
    role: 'village',
    shareRecords: store.rows('household_shares').map(share => ({
      id: share.id,
      tree: share.tree,
      household: share.household,
      shareBps: share.shareBps,
      effectiveFrom: Math.max(share.from, share.confirmed),
      to: share.to,
      confirmedDay: share.confirmed,
      basis: `集体确认日 ${share.confirmed}，拆户自该日起改变归属`,
    })),
    closures: closures.map(closure => ({
      closureId: closure.closureId,
      period: closure.period,
      area: closure.area,
      payoutRef: closure.payoutRef,
      householdPayout: closure.householdPayout,
      wagePayout: closure.wagePayout,
      pendingCents: closure.pendingCents,
      frozenCents: closure.frozenCents,
      lateAdjustments: closure.lateAdjustments,
    })),
  }
}

/**
 * 景区出账人视图：每张票能核对到发放批次与区域分配。
 * @param {import('./store.js').Store} store
 * @param {object[]} closures
 */
export function financeView(store, closures) {
  const ticketIndex = new Map()
  for (const closure of closures) {
    for (const ticket of closure.tickets) {
      const entry = ticketIndex.get(ticket.ticketId) ?? {
        ticketId: ticket.ticketId,
        saleDay: ticket.saleDay,
        faceCents: ticket.faceCents,
        distributableCents: ticket.distributableCents,
        areaCents: ticket.areaCents,
        replacement: ticket.replacement,
        refund: ticket.refund,
        batches: [],
      }
      entry.batches.push({
        closureId: closure.closureId,
        area: closure.area,
        payoutRef: closure.payoutRef,
      })
      ticketIndex.set(ticket.ticketId, entry)
    }
  }
  return {
    role: 'finance',
    tickets: [...ticketIndex.values()].sort((a, b) => a.ticketId.localeCompare(b.ticketId)),
    lateRefunds: closures.flatMap(closure =>
      closure.lateAdjustments.refunds.map(refund => ({
        ...refund,
        closureId: closure.closureId,
        payoutRef: closure.payoutRef,
      })),
    ),
  }
}

/**
 * 管理人视图：重新开售前置核对与待处理巡护缺项。
 * @param {import('./store.js').Store} store
 */
export function managerView(store) {
  const areas = [...new Set(store.rows('trees').map(tree => tree.area))].sort()
  return {
    role: 'manager',
    areas: areas.map(area => ({
      area,
      open: isAreaOpenOn(store, area, Number.MAX_SAFE_INTEGER),
      pendingGaps: pendingGaps(store, area),
      reopenChecks: store
        .rows('area_notices')
        .filter(notice => notice.area === area && notice.kind === 'openForSale')
        .map(notice => evaluateReopenGate(store, notice.id)),
    })),
  }
}

/**
 * 住户视图：只看自家的份额、代养工钱和仍在核对的款。
 * 住户可能同时是受益户（household）与巡护队成员（steward），两个视角分开列示。
 *
 * @param {import('./store.js').Store} store
 * @param {string} name
 * @param {object[]} closures
 */
export function householdView(store, name, closures) {
  const ownTrees = new Set(
    store.rows('household_shares').filter(share => share.household === name).map(share => share.tree),
  )
  const shareTimeline = [...ownTrees].flatMap(treeId => householdTimeline(store, treeId, name))

  // 义务视角：当前由谁负养护义务（村民换巡护人后可查）。
  const obligations = [...ownTrees].map(treeId => {
    const latestDay = Math.max(
      ...store
        .rows('stewardship')
        .filter(work => work.tree === treeId)
        .map(work => work.day),
      0,
    )
    return obligationOn(store, treeId, latestDay)
  }).filter(Boolean)

  const householdWorks = worksByHousehold(store, name)
  const stewardWorks = worksBySteward(store, name)

  // 从月结结果里只抽取与本户相关的已确认/待核对金额。
  const dividends = closures.flatMap(closure =>
    closure.householdLines
      .filter(line => line.household === name)
      .map(line => ({ ...line, closureId: closure.closureId })),
  )
  const wages = closures.flatMap(closure =>
    closure.wageLines
      .filter(line => line.steward === name)
      .map(line => ({ ...line, closureId: closure.closureId })),
  )
  const pending = [
    ...dividends.filter(line => line.status.startsWith('pending')),
    ...wages.filter(line => line.status === 'inReview' || line.status === 'frozenWork'),
  ]

  return {
    role: 'household',
    name,
    shares: shareTimeline,
    currentObligations: obligations,
    workOrdersAsBeneficiary: householdWorks,
    workOrdersAsSteward: stewardWorks,
    dividends: dividends.filter(line => line.status === 'confirmed' || line.status === 'frozenTicket'),
    wages: wages.filter(line => line.cents > 0),
    pending,
  }
}

/**
 * 单棵树在某日的份额与义务一览（便于“同一棵树不用找几套表”）。
 * @param {import('./store.js').Store} store
 * @param {string} treeId
 * @param {number} day
 */
export function treeSnapshot(store, treeId, day) {
  const tree = store.get('trees', treeId)
  return {
    tree: treeId,
    name: tree?.name ?? null,
    area: tree?.area ?? null,
    day,
    areaOpen: tree ? isAreaOpenOn(store, tree.area, day) : null,
    shares: effectiveSharesOn(store, treeId, day),
    obligation: obligationOn(store, treeId, day),
    workThatDay: store
      .rows('stewardship')
      .filter(work => work.tree === treeId && work.day === day)
      .map(work => resolveWork(store, work.id)),
  }
}
