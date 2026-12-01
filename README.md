# 古树份额、代养工单和门票跨期差额

## 数据约定

票务流水号区分票与退款，退款记录引用原票。day 按景区当地营业日，postedDay 是送达村集体日。金额整数分，份额 shareBps 为以万分之一计的份额。工单材料记录实际承担者与受益户，二者可能不同。

资料为本地合成记录。表与表通过各自辖域的标识关联，缺失值用 JSON `null` 表示。字段字典里的 `int` 表示整数，`text` 表示字符串，`@表名` 表示引用对应表的一条记录。

- `trees` 包含 `id`, `area`, `name`。
- `household_shares` 包含 `id`, `tree`, `household`, `shareBps`, `from`, `to`, `confirmed`。
- `allocations` 包含 `id`, `area`, `ticketType`, `revenueBps`, `from`, `to`。
- `tickets` 包含 `id`, `kind`, `original`, `day`, `postedDay`, `type`, `cents`。
- `stewardship` 包含 `id`, `tree`, `household`, `steward`, `day`, `event`, `cents`。
- `month_closures` 包含 `id`, `period`, `area`, `atDay`, `payoutRef`。

- `area_notices` 包含 `id`, `area`, `kind`, `day`, `signedBy`, `work`。
- `ticket_replacements` 包含 `id`, `ticket`, `originalType`, `acceptedType`, `day`, `difference`。

area_notices 是开闭确认和前置验收记录，票务端 ticket_replacements 是顾客完成确认的改票事实。票务规则的日期区间为左闭右开。票价分配按票据列明的比例，以整数分记账。可分部分取整后余额归同票的最大份额承担方，份额相同按区域号排序。

## 使用资料

使用 Node.js 22.23.4。读取资料及检查关联只用 Node.js 自带模块。

```sh
npm ci --offline --ignore-scripts
npm test
npm run sample
```

`npm run sample -- trees` 只输出指定表。读取程序输出原始资料，可用于本地重放，记录的出现顺序以各来源说明为准。

## 领域引擎（src/）

`src/` 在原始资料之上实现一套纯函数规则引擎，不引入任何第三方依赖。

| 模块 | 职责 |
| --- | --- |
| `store.js` | 字段字典校验、跨表引用、枚举与份额上限校验；整数分按 bps 拆分（余额归最大份额方，相同按标识排序） |
| `shares.js` | 按日份额：份额属于确认时有效的受益户，拆户自集体确认日 `confirmed` 起改变归属 |
| `stewardship.js` | 养护义务、临时接管、退回工单不计履约、核对过的工钱计给实际承担者 |
| `notices.js` | 区域开闭、待处理巡护缺项、重新开售三道核对门 |
| `tickets.js` | 入园当日票规、顾客确认改票、退款冲减、按当日有效约定做票面区域分配 |
| `settlement.js` | 月结截止、迟到材料挂账、跨期差额追溯、争议冻结 |
| `views.js` | 村集体、出账人、管理人、住户四类角色视图 |

### 规则落点

- **确认时有效的受益户**：`shares.shareEffectiveOn` 取 `max(from, confirmed) <= day < to`；确认日之前的拆户不改变归属（样本 H2 在月结日 33 之后才确认，整期不生效）。
- **退回工单不算履约、临时接管计给实际做的人**：`stewardship.resolveWork` 对 `evidenceRejected` 不计酬；被 `inspectAccepted` 核对的接管/完成工单，工钱付给 `steward` 而非受益户。
- **重新开售核对**：`notices.evaluateReopenGate` 同时核对停开条件解除、实际接手、巡护缺项工单三道门；工单已领取本身不能让封闭区域重回全区票。
- **票规按入园当日开放范围生效**：`tickets.resolveTicket` 以 `tickets.day` 取有效 `allocations` 并经 `isAreaOpenOn` 过滤封闭区域；改票只认顾客确认过的 `ticket_replacements`，差额从可分金额扣除。
- **退款与票面归属**：月结前送达（`postedDay <= atDay`）的退款冲减当期；确认后到达的退款不删除已确认分配，由 `settlement.traceAdjustment` 沿“原票 → 原区域 → 原树木 → 原票当日有效份额人”追溯，不引用本期新户。
- **月结边界**：`settlement.settleClosure` 只收 `postedDay <= atDay` 的票据与已核对工单；迟到退款、批量更正、迟到拆户资料进入 `lateAdjustments`，已确认金额保持不变。
- **争议部分冻结**：`settleClosure(store, id, { frozenTickets, frozenWorks, frozenShares })` 只冻结涉及的票、工单或份额，其余独立可确认部分照常兑付，冻结金额进 `frozenCents` 与待核对款。
- **角色辖域**：村集体可看全部变更依据；出账人每张票可核对到发放批次 `payoutRef`；管理人核对开售门；住户视图只返回自家份额、代养工钱与仍在核对的款。

### 命令行

```sh
npm run ledger -- settle [月结号]      # 全部月结或单个 area 的确认结果
npm run ledger -- tree T1 17           # 一棵树某日的份额、义务、工单一张表
npm run ledger -- household 户甲        # 住户视图
npm run ledger -- steward 队乙          # 巡护队工单与应得工钱
npm run ledger -- ticket R2            # 票面分配、改票与退款
npm run ledger -- reopen N4            # 重新开售前置核对
npm run ledger -- finance              # 出账人：票款核对到发放批次
npm run ledger -- village              # 村集体：变更依据
npm run ledger -- trace-refund R1 A 900 # 跨期差额追到原份额人
```

## 测试

`npm test` 运行 `node --test`，覆盖字段字典校验、份额确认边界、工单履约与计酬、开闭核对门、票规与改票退款、月结截止、跨期追溯、争议冻结和角色辖域。
