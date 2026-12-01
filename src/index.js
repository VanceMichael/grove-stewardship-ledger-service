/**
 * 古树份额、代养工单和门票跨期差额 —— 领域引擎入口。
 * 仅依赖 Node.js 自带模块。
 */

export { Store, validate, splitByBps } from './store.js'
export {
  shareEffectiveOn,
  effectiveWindow,
  effectiveSharesOn,
  householdTimeline,
  lateSplitsAt,
} from './shares.js'
export {
  resolveWork,
  noticesForWork,
  obligationOn,
  worksBySteward,
  worksByHousehold,
  payableWages,
} from './stewardship.js'
export {
  areaTimeline,
  isAreaOpenOn,
  allAreas,
  pendingGaps,
  evaluateReopenGate,
} from './notices.js'
export {
  activeAllocations,
  replacementFor,
  refundFor,
  resolveTicket,
  resolveAllTickets,
} from './tickets.js'
export { settleClosure, settleAll, traceAdjustment } from './settlement.js'
export {
  villageView,
  financeView,
  managerView,
  householdView,
  treeSnapshot,
} from './views.js'
