import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

import {
  Store,
  shareEffectiveOn,
  effectiveWindow,
  effectiveSharesOn,
  lateSplitsAt,
  resolveWork,
  obligationOn,
  payableWages,
  isAreaOpenOn,
  pendingGaps,
  evaluateReopenGate,
  replacementFor,
  resolveTicket,
  settleClosure,
  settleAll,
  traceAdjustment,
  householdView,
  financeView,
  treeSnapshot,
  splitByBps,
} from '../src/index.js'

const load = async name =>
  JSON.parse(await readFile(new URL('../samples/' + name, import.meta.url), 'utf8'))
const [data, schema] = await Promise.all([load('records.json'), load('fields.json')])
const newStore = () => new Store(structuredClone(data), structuredClone(schema))
const row = (table, id) => data[table].find(item => item.id === id)

// ---------------------------------------------------------------- shares
test('份额属于确认时有效的受益户：确认日之前拆户不改变归属', () => {
  const store = newStore()
  // H1: 户甲 [1,18) confirmed=2；H2: 户乙 [18,32) confirmed=35
  assert.equal(shareEffectiveOn(row('household_shares', 'H1'), 17), true)
  assert.equal(shareEffectiveOn(row('household_shares', 'H2'), 20), false) // 尚未确认
  assert.deepEqual(
    effectiveSharesOn(store, 'T1', 20).map(item => item.household),
    [],
  )
  assert.deepEqual(
    effectiveSharesOn(store, 'T1', 17).map(item => item.household),
    ['户甲'],
  )
  // 确认日当天起生效（左闭）：H2 确认日 35 已晚于窗口结束 32，样本期内始终无效
  assert.equal(shareEffectiveOn(row('household_shares', 'H2'), 30), false)
  assert.equal(shareEffectiveOn(row('household_shares', 'H2'), 31), false)
  // 用合成行验证左闭右开与确认日边界
  const synthetic = { from: 10, to: 20, confirmed: 15 }
  assert.equal(shareEffectiveOn(synthetic, 14), false) // 未确认
  assert.equal(shareEffectiveOn(synthetic, 15), true) // 确认日当天
  assert.equal(shareEffectiveOn(synthetic, 19), true)
  assert.equal(shareEffectiveOn(synthetic, 20), false) // 右端开区间
  // 确认日晚于窗口结束：整段不生效
  assert.deepEqual(effectiveWindow(row('household_shares', 'H2')), {
    from: 35,
    to: 32,
    effective: false,
  })
})

test('月结日之后才确认的拆户资料被识别为迟到材料', () => {
  const store = newStore()
  const late = lateSplitsAt(store, 33)
  assert.deepEqual(late.map(item => item.shareId), ['H2'])
  assert.equal(late[0].confirmedDay, 35)
})

// ------------------------------------------------------------ stewardship
test('退回的涉树工单不算履约，临时接管且核对过的工钱计给实际做的人', () => {
  const store = newStore()
  // W4 evidenceRejected：不计酬
  const rejected = resolveWork(store, 'W4')
  assert.equal(rejected.status, 'rejected')
  assert.equal(rejected.payableCents, 0)
  assert.equal(rejected.payee, null)

  // W2 temporarilyAccepted + W3 completed，且 W3 被 N3 inspectAccepted 核对
  const w2 = resolveWork(store, 'W2')
  const w3 = resolveWork(store, 'W3')
  assert.equal(w3.status, 'payable')
  assert.equal(w3.payee, '队乙') // 实际接管/完成者，不是受益户户甲
  assert.equal(w3.beneficiaryHousehold, '户甲')
  assert.notEqual(w3.payee, w3.beneficiaryHousehold)
  assert.ok(w3.basis.includes('N3')) // 核对依据是 inspectAccepted 通知
  assert.deepEqual(w3.basis, ['N2', 'N3', 'N4'])

  // W2 本身没有被验收通知直接引用，仍在核对；其工作经 W3 交回核对
  assert.equal(w2.status, 'inReview')

  const wages = payableWages(store)
  assert.deepEqual(wages, [{ steward: '队乙', cents: 7000, workIds: ['W3'] }])
})

test('村民换巡护人后查得到当前负养护义务的人', () => {
  const store = newStore()
  const obligation = obligationOn(store, 'T1', 19)
  assert.equal(obligation.steward, '队乙')
  assert.equal(obligation.workId, 'W3')
  // 被退回的指派不构成义务
  const t3 = obligationOn(store, 'T3', 25)
  assert.equal(t3, null)
})

// ---------------------------------------------------------------- notices
test('封闭区域按开闭通知判定开放状态，重新开售须通过核对门', () => {
  const store = newStore()
  assert.equal(isAreaOpenOn(store, 'A', 19), true)
  assert.equal(isAreaOpenOn(store, 'A', 20), false) // N1 临时封闭
  assert.equal(isAreaOpenOn(store, 'A', 28), false) // 尚未重新开售
  assert.equal(isAreaOpenOn(store, 'A', 29), true) // N4 重新开售
  assert.equal(isAreaOpenOn(store, 'B', 21), true)

  const gate = evaluateReopenGate(store, 'N4')
  assert.equal(gate.ok, true)
  assert.equal(gate.checks.closureLifted, true)
  assert.equal(gate.checks.handoverVerified, true)
  assert.equal(gate.checks.workOrdersVerified, true)
})

test('待处理巡护缺项在验收核对后才算处理', () => {
  const store = newStore()
  const gaps = pendingGaps(store, 'A')
  assert.deepEqual(
    gaps.map(gap => ({ id: gap.noticeId, resolved: gap.resolved })),
    [{ id: 'N2', resolved: true }],
  )
})

test('缺少实际接手或工单核对时重新开售门不通过', () => {
  const cloned = structuredClone(data)
  // 删掉 inspectAccepted 通知：停开条件与接手核对都缺失
  cloned.area_notices = cloned.area_notices.filter(notice => notice.kind !== 'inspectAccepted')
  const store = new Store(cloned, structuredClone(schema))
  const gate = evaluateReopenGate(store, 'N4')
  assert.equal(gate.ok, false)
  assert.ok(gate.blockers.some(text => text.includes('实际接手')))
  assert.ok(gate.blockers.some(text => text.includes('巡护缺项')))
})

// ---------------------------------------------------------------- tickets
test('门票规则按入园当日有效的开放范围生效，封闭区域不计入全区票', () => {
  const store = newStore()
  const isOpen = (area, day) => isAreaOpenOn(store, area, day)
  // R1 day17：A、B 都开放，full 65/35
  const r1 = resolveTicket(store, 'R1', { isOpen, cutoffDay: 33 })
  assert.deepEqual(
    r1.areaCents,
    [
      { area: 'A', cents: 1625 },
      { area: 'B', cents: 875 },
    ],
  )
  assert.equal(r1.distributableCents, 2500)

  // R2 day21：A 封闭；顾客确认 full -> accessible，退差额 700
  const r2 = resolveTicket(store, 'R2', { isOpen, cutoffDay: 33 })
  assert.equal(r2.effectiveType, 'accessible')
  assert.equal(r2.replacement.applied, true)
  assert.equal(r2.distributableCents, 3000 - 700)
  assert.deepEqual(r2.areaCents, [{ area: 'B', cents: 2300 }])
  // 改票后按 accessible 约定分配，A 区本就无该票种约定；封闭事实通过开放判定排除
  assert.equal(isAreaOpenOn(store, 'A', 21), false)
  assert.ok(r2.allocationBasis.every(id => id !== 'A1'))
})

test('封闭区域不能只因工单已领就重新计入全区票分配', () => {
  const cloned = structuredClone(data)
  // 造一张 day20 的 full 票：A1 约定仍有效 [1,20)？取 day19 闭区间内——
  // N1 在 day20 封闭，故用 day20 时 A1 已到期；改用 day19 造临时封闭前移的合成场景。
  cloned.area_notices = cloned.area_notices.map(notice =>
    notice.id === 'N1' ? { ...notice, day: 18 } : notice,
  )
  cloned.tickets.push({
    id: 'R5',
    kind: 'sale',
    original: null,
    day: 19,
    postedDay: 19,
    type: 'full',
    cents: 1000,
  })
  const store = new Store(cloned, structuredClone(schema))
  assert.equal(isAreaOpenOn(store, 'A', 19), false)
  const ticket = resolveTicket(
    store,
    'R5',
    { isOpen: (area, day) => isAreaOpenOn(store, area, day), cutoffDay: 33 },
  )
  assert.deepEqual(ticket.areaCents, [{ area: 'B', cents: 1000 }])
  assert.deepEqual(ticket.excludedClosedAreas, ['A'])
})

test('改票必须有顾客确认记录，未确认不改票种', () => {
  const store = newStore()
  // R3 的 replacement 是 accessible -> accessible，applied=false
  const r3 = resolveTicket(store, 'R3', {
    isOpen: (area, day) => isAreaOpenOn(store, area, day),
    cutoffDay: 33,
  })
  assert.equal(r3.effectiveType, 'accessible')
  assert.equal(r3.replacement.applied, false)
  assert.equal(r3.distributableCents, 2000)
})

test('月结前到达的退款冲减当期，月结后到达的退款不改动已确认分配', () => {
  const store = newStore()
  const isOpen = (area, day) => isAreaOpenOn(store, area, day)
  // 假设 R4 在 cutoff 33 前送达：R1 可分金额被冲减
  const beforeCutoff = resolveTicket(store, 'R1', { isOpen, cutoffDay: 36 })
  assert.equal(beforeCutoff.refund.inPeriod, true)
  assert.equal(beforeCutoff.distributableCents, 2500 - 900)

  // 实际样本 cutoff=33，R4 postedDay=36：不冲减
  const afterCutoff = resolveTicket(store, 'R1', { isOpen, cutoffDay: 33 })
  assert.equal(afterCutoff.refund.inPeriod, false)
  assert.equal(afterCutoff.distributableCents, 2500)
})

test('票面无区域明细时按当日分配约定认定，不看出勤巡护队', () => {
  const store = newStore()
  const r1 = resolveTicket(
    store,
    'R1',
    { isOpen: (area, day) => isAreaOpenOn(store, area, day), cutoffDay: 33 },
  )
  // 分配只引用 allocations 记录号，与 stewardship 在岗队伍无关
  assert.deepEqual(r1.allocationBasis, ['A1', 'A2'])
  assert.ok(!JSON.stringify(r1).includes('队'))
})

test('整数分取整余额归最大份额承担方，相同按区域号排序', () => {
  const parts = splitByBps(100, [
    { key: 'B', bps: 5000 },
    { key: 'A', bps: 5000 },
  ])
  assert.equal(parts.get('A'), 50)
  assert.equal(parts.get('B'), 50)
  // 100 按 1/3、2/3 拆分：33 + 67，余额给权重更大的 B
  const uneven = splitByBps(100, [
    { key: 'A', bps: 3333 },
    { key: 'B', bps: 6667 },
  ])
  assert.equal(uneven.get('A'), 33)
  assert.equal(uneven.get('B'), 67)
})

// ------------------------------------------------------------- settlement
test('月结把票款经区域、树木、当日有效份额分到受益户并挂发放批次', () => {
  const store = newStore()
  const areaA = settleClosure(store, 'M1')
  assert.equal(areaA.payoutRef, 'CASH-1')
  // R1 在 A 区 1625 分，T1、T2 各 813/812（余额归编号最小的 T1）
  assert.deepEqual(
    areaA.treeRevenueCents,
    [
      { tree: 'T1', cents: 813 },
      { tree: 'T2', cents: 812 },
    ],
  )
  // day17 时 T1 属户甲、T2 属户丙
  assert.deepEqual(areaA.householdPayout, [
    { household: '户丙', cents: 812 },
    { household: '户甲', cents: 813 },
  ])
  // 工钱：W3 7000 计给队乙，W4 不在 A 区
  assert.deepEqual(areaA.wagePayout, [{ steward: '队乙', cents: 7000 }])
})

test('B 区月结含改票后金额，且不纳入封闭的 A 区', () => {
  const store = newStore()
  const areaB = settleClosure(store, 'M2')
  // R1-B 875 + R2 改票后 2300 + R3 2000 = 5175，T3 独得
  assert.equal(areaB.areaRevenueCents, 5175)
  assert.deepEqual(areaB.householdPayout, [{ household: '户乙', cents: 5175 }])
})

test('确认之后的跨月退款只挂调整并追溯到原票原份额人，不垫新户', () => {
  const store = newStore()
  const areaA = settleClosure(store, 'M1')
  assert.equal(areaA.lateAdjustments.refunds.length, 1)
  const adjustment = areaA.lateAdjustments.refunds[0]
  assert.equal(adjustment.refundId, 'R4')
  assert.equal(adjustment.originalTicketId, 'R1')
  // 900 退款按 R1 的 65/35 拆分，A 区影响 floor(900*1625/2500)=585
  assert.equal(adjustment.areaImpactCents, 585)
  // 追溯到 R1 入园日（17）的有效份额人：T1 户甲、T2 户丙，不涉及户乙（H2 未确认）
  const households = adjustment.tracedTo.map(line => line.household).sort()
  assert.deepEqual(households, ['户丙', '户甲'])
  assert.ok(adjustment.tracedTo.every(line => line.household !== '户乙'))

  const traced = traceAdjustment(store, 'R1', 'A', 585)
  assert.equal(traced.reduce((sum, line) => sum + line.cents, 0), 585)
})

test('迟到的拆户权属资料不能删除已确认分配', () => {
  const store = newStore()
  const areaA = settleClosure(store, 'M1')
  // H2（户乙，confirmed=35 > cutoff=33）出现在迟到材料里，但分配里没有户乙的 T1 分红
  assert.deepEqual(areaA.lateAdjustments.splits.map(item => item.shareId), ['H2'])
  assert.ok(!areaA.householdPayout.some(line => line.household === '户乙' && areaA.treeRevenueCents.some(t => t.tree === 'T1')))
  // 已确认金额不变
  const confirmedTotal = areaA.householdPayout.reduce((sum, line) => sum + line.cents, 0)
  assert.equal(confirmedTotal, 1625)
})

test('争议只冻结涉及的份额或工单，独立可确认部分先兑付', () => {
  const store = newStore()
  // 冻结 W3 工单：A 区分红不受影响，工钱挂冻结
  const frozen = settleClosure(store, 'M1', { frozenWorks: ['W3'] })
  assert.deepEqual(frozen.wagePayout, [])
  const w3Line = frozen.wageLines.find(line => line.workId === 'W3')
  assert.equal(w3Line.status, 'frozenWork')
  assert.equal(frozen.frozenCents.works, 7000)
  // 分红照常兑付
  assert.equal(
    frozen.householdPayout.reduce((sum, line) => sum + line.cents, 0),
    1625,
  )
})

test('冻结份额时同树其余份额仍兑付，不足部分挂待核对', () => {
  const cloned = structuredClone(data)
  // 造一棵两户各 50% 的树，冻结其中一户
  cloned.trees.push({ id: 'T4', area: 'A', name: '争议古树' })
  cloned.household_shares.push(
    { id: 'H5', tree: 'T4', household: '户甲', shareBps: 5000, from: 1, to: 32, confirmed: 1 },
    { id: 'H6', tree: 'T4', household: '户丁', shareBps: 5000, from: 1, to: 32, confirmed: 1 },
  )
  const store = new Store(cloned, structuredClone(schema))
  const result = settleClosure(store, 'M1', { frozenShares: ['H6'] })
  const t4Lines = result.householdLines.filter(line => line.tree === 'T4')
  assert.ok(t4Lines.some(line => line.household === '户甲' && line.status === 'confirmed'))
  assert.ok(t4Lines.some(line => line.status === 'pendingFrozenShare'))
  assert.ok(result.pendingCents > 0)
  // T4 分到 R1-A 的三分之一（541）：户甲拿 270，冻结的户丁份额 271 挂待核对
  assert.equal(
    t4Lines.find(line => line.status === 'pendingFrozenShare').cents,
    271,
  )
  assert.equal(result.frozenCents.shares, 271)
})

// ---------------------------------------------------------------- views
test('住户视图只返回自家份额、代养工钱和仍在核对的款', () => {
  const store = newStore()
  const closures = settleAll(store)
  const view = householdView(store, '户甲', closures)
  // 户甲在 T1 的份额与义务
  assert.ok(view.shares.some(item => item.shareId === 'H1'))
  assert.equal(view.currentObligations.find(item => item.tree === 'T1').steward, '队乙')
  // 只能看到自己作为受益户的工单，看不到户丙的
  assert.ok(view.workOrdersAsBeneficiary.every(work => work.beneficiaryHousehold === '户甲'))
  // 分红来自 M1（CASH-1）
  assert.ok(view.dividends.every(line => line.household === '户甲'))

  const other = householdView(store, '户丙', closures)
  assert.ok(!JSON.stringify(other).includes('户甲'))
})

test('出账人能把票款核对到发放批次与跨月退款编码', () => {
  const store = newStore()
  const view = financeView(store, settleAll(store))
  const r1 = view.tickets.find(ticket => ticket.ticketId === 'R1')
  assert.deepEqual(
    r1.batches.map(batch => batch.payoutRef).sort(),
    ['CASH-1', 'CASH-2'],
  )
  const late = view.lateRefunds.find(item => item.refundId === 'R4')
  assert.equal(late.rule.includes('refund'), true)
  assert.equal(late.payoutRef, 'CASH-1')
})

test('一棵树一张表：同日份额、义务、工单状态合并可查', () => {
  const store = newStore()
  const snapshot = treeSnapshot(store, 'T1', 19)
  assert.equal(snapshot.areaOpen, true) // A 区 20 日才封闭，19 日仍开放
  assert.equal(snapshot.obligation.steward, '队乙')
  assert.deepEqual(snapshot.shares.map(item => item.household), []) // H2 未确认、H1 已到期
  assert.deepEqual(
    snapshot.workThatDay.map(work => work.workId),
    ['W3'],
  )
})

test('资料校验拒绝坏引用、坏枚举与超界份额', () => {
  const cloned = structuredClone(data)
  cloned.stewardship[0].event = 'notARealEvent'
  assert.throws(() => new Store(cloned, structuredClone(schema)), /event/)
  const badRef = structuredClone(data)
  badRef.trees[0].id = 'XXX'
  assert.throws(() => new Store(badRef, structuredClone(schema)), /引用/)
  const overShare = structuredClone(data)
  overShare.household_shares[0].shareBps = 12000
  assert.throws(() => new Store(overShare, structuredClone(schema)), /shareBps/)
})

test('改票记录只对其引用的票生效', () => {
  const store = newStore()
  assert.equal(replacementFor(store, 'R1'), null)
  assert.equal(replacementFor(store, 'R2').acceptedType, 'accessible')
})
