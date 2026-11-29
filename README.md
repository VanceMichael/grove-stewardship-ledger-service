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

## 使用资料

使用 Node.js 22.23.4。读取资料及检查关联只用 Node.js 自带模块。

```sh
npm ci --offline --ignore-scripts
npm test
npm run sample
```

`npm run sample -- trees` 只输出指定表。读取程序输出原始资料，可用于本地重放，记录的出现顺序以各来源说明为准。
