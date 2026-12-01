/**
 * 月结引擎。
 *
 * 边界规则（对应业务约定）：
 * - 月结确认（month_closures.atDay）之前补来的票或巡护回执可以改当期；
 * - 确认之后的退款、批量更正或迟到的拆户权属资料不能删除已确认分配，
 *   只能挂为指向原票款/原份额人/养护合约的跨期调整；
 * - 不能拿本期新户的份额垫原来老户的差额；
 * - 争议只冻结涉及的份额或工单，能够独立确认的部分先兑付。
 */

import { splitByBps } from './store.js'
import { effectiveSharesOn, lateSplitsAt } from './shares.js'
import { resolveWork } from './stewardship.js'
import { resolveTicket } from './tickets.js'
import { isAreaOpenOn } from './notices.js'

/**
 * 区域 -> 区域内树木（按树编号排序，便于取整归属稳定）。
 * @param {import('./store.js').Store} store
 */
function treesByArea(store) {
  const map = new Map()
  for (const tree of [...store.rows('trees')].sort((a, b) => a.id.localeCompare(b.id))) {
    const list = map.get(tree.area) ?? []
    list.push(tree)
    map.set(tree.area, list)
  }
  return map
}

/**
 * 把区域票款均分到该区域树木；取整余额归树编号最小的树。
 * @param {number} cents
 * @param {{ id: string }[]} trees
 */
function splitAcrossTrees(cents, trees) {
  if (!trees.length) return new Map()
  const base = Math.floor(cents / trees.length)
  const result = new Map(trees.map(tree => [tree.id, base]))
  const used = base * trees.length
  if (cents > used) result.set(trees[0].id, (result.get(trees[0].id) ?? 0) + (cents - used))
  return result
}

/**
 * 计算一次月结（单个 area 的 month_closures 记录）。
 *
 * @param {import('./store.js').Store} store
 * @param {string} closureId
 * @param {{ frozenTickets?: string[], frozenWorks?: string[], frozenShares?: string[] }} [disputes]
 */
export function settleClosure(store, closureId, disputes = {}) {
  const closure = store.get('month_closures', closureId)
  if (!closure) throw new Error(`找不到月结记录 ${closureId}`)
  const cutoffDay = closure.atDay
  const area = closure.area
  const areaTrees = treesByArea(store).get(area) ?? []
  const frozenTickets = new Set(disputes.frozenTickets ?? [])
  const frozenWorks = new Set(disputes.frozenWorks ?? [])
  const frozenShares = new Set(disputes.frozenShares ?? [])

  const isOpen = (candidateArea, day) => isAreaOpenOn(store, candidateArea, day)

  // ---- 1. 当期票据：postedDay <= cutoffDay 才进入当期 ----------------
  const ticketResults = store
    .rows('tickets')
    .filter(ticket => ticket.kind === 'sale' && ticket.postedDay <= cutoffDay)
    .sort((a, b) => (a.day - b.day) || a.id.localeCompare(b.id))
    .map(ticket => resolveTicket(store, ticket.id, { isOpen, cutoffDay }))

  // ---- 2. 区域票款 -> 树木 -> 当日有效受益户 -------------------------
  const householdLines = []
  const treeTotals = new Map(areaTrees.map(tree => [tree.id, 0]))
  const frozenCents = { shares: 0, tickets: 0, works: 0 }
  let areaRevenueCents = 0

  for (const ticket of ticketResults) {
    const areaPart = ticket.areaCents.find(line => line.area === area)
    if (!areaPart || areaPart.cents === 0) continue
    const ticketFrozen = frozenTickets.has(ticket.ticketId)
    areaRevenueCents += areaPart.cents

    const perTree = splitAcrossTrees(areaPart.cents, areaTrees)
    for (const tree of areaTrees) {
      const treeCents = perTree.get(tree.id) ?? 0
      treeTotals.set(tree.id, (treeTotals.get(tree.id) ?? 0) + treeCents)

      const shares = effectiveSharesOn(store, tree.id, ticket.saleDay)
      const activeShares = shares.filter(share => !frozenShares.has(share.source))
      const activeBps = activeShares.reduce((sum, share) => sum + share.shareBps, 0)
      const totalBps = shares.reduce((sum, share) => sum + share.shareBps, 0)
      // 争议只冻结涉及的份额：冻结部分挂待核对，不把它的钱摊给其余户。
      const frozenTreeCents =
        totalBps > 0 ? treeCents - Math.floor((treeCents * activeBps) / totalBps) : 0
      if (frozenTreeCents > 0) frozenCents.shares += frozenTreeCents
      const payableTreeCents = treeCents - frozenTreeCents
      const weights = activeShares.map(share => ({ key: share.household, bps: share.shareBps }))
      const allocated = weights.length ? splitByBps(payableTreeCents, weights) : new Map()
      const allocatedSum = [...allocated.values()].reduce((sum, value) => sum + value, 0)

      for (const [household, cents] of allocated) {
        householdLines.push({
          household,
          tree: tree.id,
          ticketId: ticket.ticketId,
          saleDay: ticket.saleDay,
          cents,
          shareSource: shares.find(share => share.household === household)?.source ?? null,
          status: 'confirmed',
          payoutRef: closure.payoutRef,
        })
      }

      const unallocated = treeCents - allocatedSum
      if (unallocated > 0) {
        const status =
          shares.length === 0 ? 'pendingNoEffectiveShare' : 'pendingFrozenShare'
        householdLines.push({
          household: null,
          tree: tree.id,
          ticketId: ticket.ticketId,
          saleDay: ticket.saleDay,
          cents: unallocated,
          shareSource: null,
          status,
          payoutRef: null,
        })
      }
    }
    if (ticketFrozen) {
      // 冻结不删除，只标记：该票名下已算金额仍可追溯，但暂不兑付。
      for (const line of householdLines) {
        if (line.ticketId === ticket.ticketId && line.status === 'confirmed') line.status = 'frozenTicket'
      }
    }
  }
  // ---- 3. 养护工钱：实际承担者，按工单核对结果 -----------------------
  const wageLines = []
  for (const work of store.rows('stewardship')) {
    if (store.treeArea(work.tree) !== area) continue
    const resolved = resolveWork(store, work.id)
    const workFrozen = frozenWorks.has(work.id)
    const line = {
      workId: work.id,
      tree: work.tree,
      steward: work.steward,
      beneficiaryHousehold: work.household,
      event: work.event,
      status: resolved.status,
      cents: 0,
      payoutRef: null,
    }
    if (resolved.status === 'payable' && !workFrozen) {
      line.cents = resolved.payableCents
      line.payoutRef = closure.payoutRef
    } else if (resolved.status === 'payable' && workFrozen) {
      line.cents = resolved.payableCents
      line.status = 'frozenWork'
      frozenCents.works += resolved.payableCents
    }
    wageLines.push(line)
  }

  // ---- 4. 月结后的迟到材料：只挂调整，不动已确认分配 -----------------
  const lateRefunds = store
    .rows('tickets')
    .filter(ticket => ticket.kind === 'refund' && ticket.postedDay > cutoffDay)
    .map(refund => {
      const original = store.get('tickets', refund.original)
      const originalResult = original
        ? resolveTicket(store, original.id, { isOpen, cutoffDay })
        : null
      // 差额按原票当日的区域分配比例落到原票款，再追到原份额人。
      const areaShare = originalResult?.areaCents.find(line => line.area === area)
      const totalAllocated = (originalResult?.areaCents ?? []).reduce((sum, line) => sum + line.cents, 0)
      const areaImpact =
        areaShare && totalAllocated > 0
          ? Math.floor((refund.cents * areaShare.cents) / totalAllocated)
          : 0
      return {
        refundId: refund.id,
        originalTicketId: refund.original,
        refundPostedDay: refund.postedDay,
        cents: refund.cents,
        areaImpactCents: areaImpact,
        tracedTo: areaImpact > 0 ? traceAdjustment(store, refund.original, area, areaImpact) : [],
        rule: '跨月退款编码 refund，确认后到达，不冲减已确认分配',
      }
    })

  const lateSplitRows = lateSplitsAt(store, cutoffDay)
    .filter(share => areaTrees.some(tree => tree.id === share.tree))
    .map(share => ({ ...share, rule: '迟到的拆户权属资料，归属自确认日起对未来期间生效' }))

  // ---- 5. 汇总 -------------------------------------------------------
  const householdPayout = new Map()
  let pendingCents = 0
  let frozenTicketCents = 0
  for (const line of householdLines) {
    if (line.status === 'confirmed') {
      householdPayout.set(line.household, (householdPayout.get(line.household) ?? 0) + line.cents)
    } else if (line.status === 'frozenTicket') {
      frozenTicketCents += line.cents
    } else {
      pendingCents += line.cents
    }
  }
  frozenCents.tickets += frozenTicketCents
  const wagePayout = new Map()
  let wagePendingCents = 0
  for (const line of wageLines) {
    if (line.status === 'payable') {
      wagePayout.set(line.steward, (wagePayout.get(line.steward) ?? 0) + line.cents)
    } else if (line.status === 'inReview' || line.status === 'frozenWork') {
      wagePendingCents += line.cents
    }
  }

  return {
    closureId,
    period: closure.period,
    area,
    cutoffDay,
    payoutRef: closure.payoutRef,
    tickets: ticketResults,
    treeRevenueCents: [...treeTotals.entries()].map(([tree, cents]) => ({ tree, cents })),
    householdLines,
    householdPayout: [...householdPayout.entries()]
      .map(([household, cents]) => ({ household, cents }))
      .sort((a, b) => a.household.localeCompare(b.household)),
    wageLines,
    wagePayout: [...wagePayout.entries()]
      .map(([steward, cents]) => ({ steward, cents }))
      .sort((a, b) => a.steward.localeCompare(b.steward)),
    areaRevenueCents,
    pendingCents,
    wagePendingCents,
    frozenCents,
    lateAdjustments: { refunds: lateRefunds, splits: lateSplitRows },
  }
}

/**
 * 对外可用的差额追溯：给定原票与目标区域，返回应落在哪些原份额人。
 *
 * @param {import('./store.js').Store} store
 * @param {string} originalTicketId
 * @param {string} area
 * @param {number} refundCents
 */
export function traceAdjustment(store, originalTicketId, area, refundCents) {
  const original = store.get('tickets', originalTicketId)
  if (!original) return []
  const areaTrees = [...store.rows('trees')]
    .filter(tree => tree.area === area)
    .sort((a, b) => a.id.localeCompare(b.id))
  if (!areaTrees.length) return []

  const result = []
  const perTree = splitAcrossTrees(refundCents, areaTrees)
  for (const tree of areaTrees) {
    const treeCents = perTree.get(tree.id) ?? 0
    const shares = effectiveSharesOn(store, tree.id, original.day)
    if (!shares.length) {
      result.push({ tree: tree.id, household: null, cents: treeCents, reason: '原票当日无已确认份额人，挂待核对' })
      continue
    }
    const parts = splitByBps(
      treeCents,
      shares.map(share => ({ key: share.household, bps: share.shareBps })),
    )
    for (const [household, cents] of parts) {
      result.push({
        tree: tree.id,
        household,
        cents,
        shareSource: shares.find(share => share.household === household)?.source ?? null,
        reason: '沿原票当日有效份额追溯，不涉及本期新户',
      })
    }
  }
  return result
}

/**
 * 汇总多个月结，出账人可对票款核对到发放批次。
 * @param {import('./store.js').Store} store
 * @param {{ frozenTickets?: string[], frozenWorks?: string[], frozenShares?: string[] }} [disputes]
 */
export function settleAll(store, disputes = {}) {
  return store
    .rows('month_closures')
    .sort((a, b) => (a.atDay - b.atDay) || a.id.localeCompare(b.id))
    .map(closure => settleClosure(store, closure.id, disputes))
}
