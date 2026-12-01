#!/usr/bin/env node
/**
 * 台账命令行：
 *   node tools/ledger.js settle [月结号]     月结确认（全部或单个 area）
 *   node tools/ledger.js tree <树编号> <日>  一棵树某日的份额、义务、工单
 *   node tools/ledger.js household <住户>    住户视图：自家份额/工钱/待核对款
 *   node tools/ledger.js steward <巡护队>    巡护队工单与应得工钱
 *   node tools/ledger.js ticket <票号>       票面分配、改票与退款核对
 *   node tools/ledger.js reopen <开售通知号> 重新开售前置核对
 *   node tools/ledger.js finance             出账人：票款核对到发放批次
 *   node tools/ledger.js village             村集体：变更依据全量视图
 */

import { readFile } from 'node:fs/promises'
import {
  Store,
  settleAll,
  settleClosure,
  treeSnapshot,
  householdView,
  worksBySteward,
  resolveTicket,
  evaluateReopenGate,
  financeView,
  villageView,
  isAreaOpenOn,
  traceAdjustment,
} from '../src/index.js'

const root = new URL('..', import.meta.url)
const [data, schema] = await Promise.all([
  readFile(new URL('samples/records.json', root), 'utf8').then(JSON.parse),
  readFile(new URL('samples/fields.json', root), 'utf8').then(JSON.parse),
])
const store = new Store(data, schema)
const closures = settleAll(store)

const [command, ...args] = process.argv.slice(2)
const print = value => process.stdout.write(JSON.stringify(value, null, 2) + '\n')

switch (command) {
  case 'settle': {
    print(args[0] ? settleClosure(store, args[0]) : closures)
    break
  }
  case 'tree': {
    print(treeSnapshot(store, args[0], Number(args[1])))
    break
  }
  case 'household': {
    print(householdView(store, args[0], closures))
    break
  }
  case 'steward': {
    print(
      worksBySteward(store, args[0]).map(work => ({
        ...work,
        areaOpen: work ? isAreaOpenOn(store, work.area, work.day) : null,
      })),
    )
    break
  }
  case 'ticket': {
    const cutoffDay = Math.max(...store.rows('month_closures').map(closure => closure.atDay))
    print(
      resolveTicket(store, args[0], {
        isOpen: (area, day) => isAreaOpenOn(store, area, day),
        cutoffDay,
      }),
    )
    break
  }
  case 'reopen': {
    print(evaluateReopenGate(store, args[0]))
    break
  }
  case 'finance': {
    print(financeView(store, closures))
    break
  }
  case 'village': {
    print(villageView(store, closures))
    break
  }
  case 'trace-refund': {
    // node tools/ledger.js trace-refund <原票号> <区域> <退款分>
    print(traceAdjustment(store, args[0], args[1], Number(args[2])))
    break
  }
  default: {
    process.stderr.write(
      '用法：settle | tree <树编号> <日> | household <住户> | steward <巡护队> | ' +
        'ticket <票号> | reopen <通知号> | finance | village | trace-refund <原票号> <区域> <退款分>\n',
    )
    process.exitCode = 1
  }
}
