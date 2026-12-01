/**
 * 资料装载与校验：字段字典、记录号唯一性、跨表关联与枚举值。
 * 仅使用 Node.js 自带模块。
 */

const TICKET_KINDS = new Set(['sale', 'refund'])
const STEWARDSHIP_EVENTS = new Set([
  'assigned',
  'temporarilyAccepted',
  'completed',
  'evidenceRejected',
])
const NOTICE_KINDS = new Set([
  'temporaryClosure',
  'needsInspection',
  'inspectAccepted',
  'openForSale',
])

/**
 * 按字段字典校验资料，返回全部问题（空数组表示通过）。
 * @param {Record<string, unknown[]>} data
 * @param {Record<string, Record<string, string>>} schema
 * @returns {string[]}
 */
export function validate(data, schema) {
  const problems = []
  const reject = message => problems.push(message)

  for (const table of Object.keys(schema)) {
    if (!Array.isArray(data[table])) {
      reject(`缺少资料表 ${table}`)
      continue
    }
  }
  if (problems.length) return problems

  const idIndex = new Map()
  for (const [table, rows] of Object.entries(data)) {
    const ids = new Set()
    for (const row of rows) {
      if (ids.has(row.id)) reject(`${table} 出现重复记录号 ${row.id}`)
      ids.add(row.id)
    }
    idIndex.set(table, ids)
  }

  for (const [table, fields] of Object.entries(schema)) {
    for (const row of data[table]) {
      const keys = Object.keys(row)
      if (keys.join('|') !== Object.keys(fields).join('|')) {
        reject(`${table}.${row.id} 字段与字段字典不一致`)
      }
      for (const [key, kind] of Object.entries(fields)) {
        const value = row[key]
        if (value === null) continue
        if (kind === 'int') {
          if (!Number.isSafeInteger(value)) reject(`${table}.${row.id}.${key} 应为整数`)
        } else if (kind.startsWith('@')) {
          const refTable = kind.slice(1)
          if (!idIndex.get(refTable)?.has(value)) {
            reject(`${table}.${row.id}.${key} 引用了不存在的 ${refTable}.${value}`)
          }
        } else if (typeof value !== 'string') {
          reject(`${table}.${row.id}.${key} 应为字符串`)
        }
      }
    }
  }

  for (const ticket of data.tickets) {
    if (!TICKET_KINDS.has(ticket.kind)) reject(`tickets.${ticket.id} 的 kind 不在约定范围内`)
    if (ticket.kind === 'refund') {
      if (!ticket.original) reject(`退款票 ${ticket.id} 必须引用原票`)
      const original = data.tickets.find(item => item.id === ticket.original)
      if (original && original.kind !== 'sale') reject(`退款票 ${ticket.id} 的原票 ${ticket.original} 不是销售票`)
    }
    if (ticket.kind === 'sale' && ticket.original !== null) {
      reject(`销售票 ${ticket.id} 不应携带 original 引用`)
    }
    if (ticket.cents < 0) reject(`tickets.${ticket.id} 金额不能为负`)
  }

  for (const order of data.stewardship) {
    if (!STEWARDSHIP_EVENTS.has(order.event)) {
      reject(`stewardship.${order.id} 的 event ${order.event} 不在约定范围内`)
    }
    if (order.cents < 0) reject(`stewardship.${order.id} 工钱不能为负`)
  }

  for (const notice of data.area_notices) {
    if (!NOTICE_KINDS.has(notice.kind)) {
      reject(`area_notices.${notice.id} 的 kind 不在约定范围内`)
    }
  }

  for (const share of data.household_shares) {
    if (share.shareBps < 0 || share.shareBps > 10000) {
      reject(`household_shares.${share.id} 的 shareBps 超出 0..10000`)
    }
    if (share.from >= share.to) reject(`household_shares.${share.id} 的日期区间应为左闭右开且非空`)
    if (share.confirmed < share.from) reject(`household_shares.${share.id} 确认日早于起始日`)
  }

  for (const allocation of data.allocations) {
    if (allocation.revenueBps < 0 || allocation.revenueBps > 10000) {
      reject(`allocations.${allocation.id} 的 revenueBps 超出 0..10000`)
    }
    if (allocation.from >= allocation.to) reject(`allocations.${allocation.id} 的日期区间应为左闭右开且非空`)
  }

  // 同一棵树同一天生效的份额不得超过 100%
  for (const tree of data.trees) {
    const rows = data.household_shares.filter(share => share.tree === tree.id)
    const days = new Set()
    for (const row of rows) {
      for (let day = Math.max(row.from, row.confirmed); day < row.to; day += 1) days.add(day)
    }
    for (const day of days) {
      const total = rows
        .filter(row => Math.max(row.from, row.confirmed) <= day && day < row.to)
        .reduce((sum, row) => sum + row.shareBps, 0)
      if (total > 10000) reject(`${tree.id} 在第 ${day} 营业日的生效份额合计超过 10000`)
    }
  }

  return problems
}

/**
 * 带索引的资料仓库；构造时即完成校验。
 */
export class Store {
  /**
   * @param {Record<string, any[]>} data
   * @param {Record<string, Record<string, string>>} [schema]
   */
  constructor(data, schema) {
    if (schema) {
      const problems = validate(data, schema)
      if (problems.length) {
        const error = new Error(`资料校验未通过：\n- ${problems.join('\n- ')}`)
        error.problems = problems
        throw error
      }
    }
    this.data = data
    this.maps = new Map()
    for (const [table, rows] of Object.entries(data)) {
      this.maps.set(table, new Map(rows.map(row => [row.id, row])))
    }
  }

  /** @param {string} table @param {string} id */
  get(table, id) {
    return this.maps.get(table)?.get(id) ?? null
  }

  /** @param {string} table */
  rows(table) {
    return this.data[table]
  }

  /** 树编号 -> 区域 */
  treeArea(treeId) {
    return this.get('trees', treeId)?.area ?? null
  }
}

/**
 * 按 bps 权重拆分整数分：先逐项向下取整，余额归最大权重方；
 * 权重相同按标识升序。返回与 weights 同序的金额数组。
 * @param {number} cents
 * @param {{ key: string, bps: number }[]} weights
 * @returns {Map<string, number>}
 */
export function splitByBps(cents, weights) {
  const ordered = [...weights].sort((a, b) => (b.bps - a.bps) || a.key.localeCompare(b.key))
  const totalBps = ordered.reduce((sum, item) => sum + item.bps, 0)
  const result = new Map()
  let used = 0
  for (const item of ordered) {
    const part = totalBps === 0 ? 0 : Math.floor((cents * item.bps) / totalBps)
    result.set(item.key, part)
    used += part
  }
  if (ordered.length && cents > used) {
    result.set(ordered[0].key, (result.get(ordered[0].key) ?? 0) + (cents - used))
  }
  return result
}
