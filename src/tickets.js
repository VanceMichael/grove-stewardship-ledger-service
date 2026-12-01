/**
 * 门票规则与票面分配。
 *
 * 关键规则：
 * - 门票规则按游客入园当日（tickets.day）有效的区域开放范围与分配约定生效；
 * - 已预约全区票错过观赏区开放的，须有顾客完成确认的 ticket_replacements，
 *   售票方才可改成限区票并按 difference 退差额；
 * - 已退款的票不再计入同笔可分金额；
 * - 票面无区域明细时，按当日有效的 allocations 认定归属，
 *   不看哪个巡护队在岗；
 * - 不能只因巡护工单已领就把封闭区域重新计入全区票分配；
 * - 金额以整数分记账，取整余额归同票最大份额承担方，相同按区域号排序。
 */

import { splitByBps } from './store.js'

/** @typedef {import('./store.js').Store} Store */

/**
 * 当日有效、且区域当日开放的分配约定。
 * 区间左闭右开。
 * @param {Store} store
 * @param {string} ticketType
 * @param {number} day
 * @param {(area: string, day: number) => boolean} isOpen
 */
export function activeAllocations(store, ticketType, day, isOpen) {
  return store
    .rows('allocations')
    .filter(
      row =>
        row.ticketType === ticketType &&
        row.from <= day &&
        day < row.to &&
        isOpen(row.area, day),
    )
    .sort((a, b) => a.area.localeCompare(b.area))
}

/**
 * 顾客已确认的改票事实（同票取记录号最大的一条作为最终结果）。
 * @param {Store} store
 * @param {string} ticketId
 */
export function replacementFor(store, ticketId) {
  const rows = store
    .rows('ticket_replacements')
    .filter(row => row.ticket === ticketId)
    .sort((a, b) => (a.day - b.day) || a.id.localeCompare(b.id))
  return rows.at(-1) ?? null
}

/**
 * 票的退款记录（同原票取记录号最大的一条）。
 * @param {Store} store
 * @param {string} ticketId
 */
export function refundFor(store, ticketId) {
  const rows = store
    .rows('tickets')
    .filter(ticket => ticket.kind === 'refund' && ticket.original === ticketId)
    .sort((a, b) => (a.day - b.day) || a.id.localeCompare(b.id))
  return rows.at(-1) ?? null
}

/**
 * 解析单张销售票：生效票种、可分金额、按区域的票面分配。
 *
 * @param {Store} store
 * @param {string} ticketId
 * @param {{ isOpen: (area: string, day: number) => boolean, cutoffDay: number }} ctx
 */
export function resolveTicket(store, ticketId, ctx) {
  const ticket = store.get('tickets', ticketId)
  if (!ticket || ticket.kind !== 'sale') return null

  const replacement = replacementFor(store, ticketId)
  const refund = refundFor(store, ticketId)

  // 改票须由顾客确认：存在 replacement 才改变生效票种与可分金额。
  const effectiveType = replacement ? replacement.acceptedType : ticket.type
  const replacementDifference = replacement ? replacement.difference : 0
  const replacementApplied = replacement !== null && replacement.originalType !== replacement.acceptedType

  // 月结确认之前送达（postedDay <= cutoffDay）的退款才冲减当期可分金额。
  const refundInPeriod = refund !== null && refund.postedDay <= ctx.cutoffDay
  const refundCents = refundInPeriod ? refund.cents : 0

  const distributableCents = Math.max(0, ticket.cents - replacementDifference - refundCents)

  const allocationRows = activeAllocations(store, effectiveType, ticket.day, ctx.isOpen)
  const weights = allocationRows.map(row => ({ key: row.area, bps: row.revenueBps }))
  const areaCents = weights.length
    ? [...splitByBps(distributableCents, weights)]
    : []

  return {
    ticketId: ticket.id,
    saleDay: ticket.day,
    postedDay: ticket.postedDay,
    originalType: ticket.type,
    effectiveType,
    faceCents: ticket.cents,
    replacement: replacement
      ? {
          id: replacement.id,
          originalType: replacement.originalType,
          acceptedType: replacement.acceptedType,
          difference: replacement.difference,
          applied: replacementApplied,
        }
      : null,
    refund: refund
      ? {
          id: refund.id,
          cents: refund.cents,
          postedDay: refund.postedDay,
          inPeriod: refundInPeriod,
        }
      : null,
    distributableCents,
    excludedClosedAreas: [
      ...new Set(
        store
          .rows('allocations')
          .filter(row => row.ticketType === effectiveType && row.from <= ticket.day && ticket.day < row.to)
          .map(row => row.area)
          .filter(area => !ctx.isOpen(area, ticket.day)),
      ),
    ].sort(),
    areaCents: areaCents.map(([area, cents]) => ({ area, cents })),
    allocationBasis: allocationRows.map(row => row.id),
  }
}

/**
 * 月结视角下全部销售票的解析结果，按入园日、记录号排序。
 * @param {Store} store
 * @param {{ isOpen: (area: string, day: number) => boolean, cutoffDay: number }} ctx
 */
export function resolveAllTickets(store, ctx) {
  return store
    .rows('tickets')
    .filter(ticket => ticket.kind === 'sale')
    .sort((a, b) => (a.day - b.day) || a.id.localeCompare(b.id))
    .map(ticket => resolveTicket(store, ticket.id, ctx))
}
