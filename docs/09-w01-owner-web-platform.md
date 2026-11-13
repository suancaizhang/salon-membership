# W01 店主 Web 管理平台

> 范围决策日期：2026-11-13
> 状态：W01 本地开发与自动化验收完成；正式网站微信登录待接入
> 基线：[技术方案](02-technical-design.md) · [开发计划](03-development-plan.md) · [T05 开发记录](08-t05-development.md)
> 确认记录：2026-11-13 用户确认「Web 做商家管理主端，小程序保留移动操作」，授权按 W01 范围与测试 Interface 实施。

## 1 范围决策与职责划分

新增 `apps/owner-web`，形成两个独立微信小程序、商家管理 Web 和平台 Web 后台共存的四个业务入口。Web 为商家管理主端，小程序保留移动操作；两端共用身份授权、业务规则与数据。现有功能先保留，后续配置、会员整理、退款及导入导出优先 Web；经门店验证再逐项调整旧入口。若前台主要使用电脑，可另行增加 Web 收银，不永久限定开单收款只能在小程序。

| 能力 | 主端与重叠处理 | W01 的 Web 范围 |
|---|---|---|
| 开单、扫码、现金收款、外部款补录、免单完成 | 本轮保留小程序已有流程，后续依据前台设备评估 Web 收银 | 不做 |
| 订单临时改价、免单批准 | 现阶段商家小程序为主端，延续 T05；Web 只读批准历史 | 只读，不提供批准或修改按钮 |
| 日结查看与核对 | 店主 Web 为管理主端；小程序保留 T04/T05 基础日结只读入口 | 按日期查看既有汇总；不提交核对、不关日 |
| 批准记录查询 | Web 为跨订单查询主端；小程序保留订单内只读历史 | 读取本店改价、免单批准；不把审计列表冒充批准历史 |
| 门店、服务及人员配置 | Web 规划为管理主端；W01 不迁移，现有 T03 小程序配置继续可用 | 不做；后续 W 切片再确认 Web 写入及小程序只读范围 |
| 退款审批与处理 | Web 为管理主端，小程序承接现场申请；T06 保留原业务目标，管理界面优先 Web | 不做；后续切片复用退款业务，确有移动审批需求可复用同一动作 |
| 店主领取授权、收银邀请与撤权、客服案件授权 | W01 保留小程序现有入口；Web 不新增授权管理 | 不做；登录不能创建或领取门店授权 |
| 平台开通、平台账号、客服案件分配 | `apps/admin-web`，使用平台身份 | 不做；owner-web 不请求任何 `/api/platform/*` |

后续管理能力通过独立 W 切片递增。W01 不预建退款中心、通用配置框架、会员管理、导入导出、渠道对账或占位菜单，也不在本轮搬迁既有小程序功能。未来主端调整需要在对应切片单独记录，不据本表删减 T01–T05 行为。

## 2 编号、依赖与首个增量

W01 是独立的店主管理端切片，不占用或重排 T 编号。T01–T05 仍为已交付的本地能力；下一原业务切片仍是 T06。W01 不依赖尚未实现的退款、会员或渠道能力，也不成为 T06 的新增前置条件。

| 依赖 | 使用的已交付能力 |
|---|---|
| T01（身份基础） | `users`、`auth_identities`、`sessions.client='merchant'`、店主授权及开发登录 |
| T02（有效授权） | 当前员工状态与店主角色、门店隔离、撤权后重新校验 |
| T04（基础日结） | 现金实收与服务消费的只读汇总 |
| T05（当前数据口径） | 免单、外部实收/记账汇总、不可变的改价与免单批准历史 |

开发计划表以 T05 为直接代码依赖，T01–T04 由依赖链包含；这里展开列明身份、权限和数据来源。

W01 首个增量只包含这一条流程：**开发登录 → 服务器返回有效店主授权门店 → 选择门店 → 日结或批准记录只读查询 → 退出**。

- 未获店主授权时显示空态；只有收银授权的门店不出现在列表。同一账号在 A 店为店主、B 店为收银时，只展示 A 店，筛选在服务端完成。
- 切店、切日期时先清空旧结果；旧请求晚返回不能覆盖新门店或新日期。查询失败显示错误和重试，不伪造零交易或继续展示旧店数据。
- 日结直接使用服务端 `DailySummary`：现金按记账日、服务按发生日、外部款分别按实际收款日与记账日、免单原价单独展示，沿用 `Asia/Shanghai`。不把不同口径相加称为收入。
- 日结是实时汇总，保留「人工确认」「尚未核对」说明，无交易的有效日期才显示零；没有持久化的确认、修订或渠道账单。
- 批准记录读取既有 `order_approvals`，包含订单编号、版本、原价、前次应付、批准应付、改价/免单类型、原因、批准人编号和时间。每个版本分别展示，不合并相同金额的多次批准。
- 首轮批准列表限定最近 100 条，按批准时间倒序、订单编号与版本固定排序；响应契约返回展示上限及是否还有记录。页面据响应说明范围，不假称完整历史；分页、搜索和导出另行切片。

## 3 会话方案决策

### 3.1 选择独立 HttpOnly Cookie

**店主 Web 采用 `merchant_session` HttpOnly Cookie；商家小程序继续使用原 Bearer token。** 两种传输复用同一商家身份 Module 和商家会话表，不新增账号体系或 `owner` 客户端类型；店主身份始终取自当前 `store_staff`，不接受客户端传入角色或权限。

选择 Cookie 是为了让浏览器脚本无需读取或持久化商家令牌，刷新页面仍可恢复会话；由此产生的 CSRF 防护在本切片同时落实。Cookie 与平台的 `platform_session` 使用不同名称、独立会话值，互不回退、交换或注销。

| 项目 | W01 约定 |
|---|---|
| Cookie 属性 | `HttpOnly`、`SameSite=Strict`、`Path=/api`，不设置 `Domain`；到期时间等于现有商家会话的 8 小时期限 |
| Secure | HTTPS 部署必须开启；只允许本地 HTTP 开发/隔离测试关闭，生产启动保护继续保留 |
| 浏览器调用 | 通过 owner-web 同源 `/api` 代理，使用 `credentials: 'same-origin'`；不存入 localStorage/sessionStorage，不拼接 Bearer |
| 刷新恢复 | 读取店主门店列表以核验会话；401 清空门店、日结和批准记录并回到登录，不自动延长会话 |
| 退出 | 撤销当前商家会话，再用相同 Cookie 属性清除 Cookie；重放旧 Cookie 仍为401，不能只做页面退出 |
| 凭据冲突 | 新 Web 查询入口或 Cookie 登录/退出分支同时收到 `Authorization` 时返回400 `AMBIGUOUS_CREDENTIALS`；不静默选择另一个账号 |

Cookie 属性和脚本可见性的依据见 [MDN Set-Cookie](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Set-Cookie)。上述配置已通过 HTTP 和浏览器测试，实际结果见第7节。

### 3.2 开发登录及旧 HTTP 断言兼容

沿用 `POST /api/auth/merchant/development` 和严格的 `{ identity }` 输入。新增传输标记请求头 `X-Merchant-Session: cookie`，由固定入口选择 Cookie 响应；这个标记只选择令牌传输方式，不指定客户端身份、店主角色或门店范围。

- **无传输标记**：保持 T01–T05 的 `{ token, expiresAt }` 响应，不设置商家 Cookie；原 `tests/http.test.ts`、小程序与既有 e2e 授权流程继续使用 Bearer，严格拒绝未知 `role/client` 字段的断言保留。
- **Cookie 标记**：必须通过店主 Origin 校验，调用同一 `Onboarding.loginMerchant`，只返回 `{ expiresAt }` 并设置 `merchant_session`，响应体不含 token。登录失败不签发 Cookie。
- `POST /api/auth/merchant/logout` 同样用该标记进入 Cookie 分支；无标记时仍按原 Bearer 注销，忽略浏览器可能附带的商家 Cookie，不改变旧分支语义。
- 既有 `/api/merchant/stores`、收银及授权写端点继续只取 Bearer。新增 Web 只读入口只取商家 Cookie，不能以 Cookie 调用旧收银写端点。
- `/api/platform/*` 继续只取平台 Cookie；单独携带商家 Cookie 或商家 Bearer 均无法认证。平台写请求若先被现有 Origin 检查拒绝，可以是403；证明「商家会话访问平台401」时使用平台 GET 或合法平台 Origin，避免将防 CSRF 的403误判为身份校验。

正式微信网站扫码不复用小程序 `code2Session` 充当已接通。Web 在非开发模式下明确显示网站登录尚未配置，不尝试调用小程序正式登录接口，也不开放开发身份输入。网站应用资质、回调、身份绑定及真机验证另行落实。

### 3.3 CSRF、跨站与限流

W01 采用「同源代理 + 精确 Origin + JSON 与自定义请求头 + SameSite」防护，与现有平台 Origin 中间件模式对齐；不引入宽泛的跨域凭据许可。这里的组合参考 [OWASP CSRF 指南](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html)，CORS 和 SameSite 均不单独承担鉴权。

1. 增加独立 `ownerOrigin` 配置，本地建议 `http://127.0.0.1:5174`，平台 `adminOrigin` 保持5173。Cookie 登录、退出和今后任何 Cookie 写入都要求 Origin 与 `ownerOrigin` 完全相等；缺失、`null`、外站及仅子域/字符串前缀相似均返回403 `ORIGIN_DENIED`，不退回 Referer 放行。
2. Cookie 登录/退出只接受 JSON 和上述自定义头；旧无标记 Bearer 登录若带浏览器 Origin，只允许原 `adminOrigin` 或已配置 `ownerOrigin`，拒绝其他站点，防止以旧分支绕过 Web 登录 Origin 校验；无 Origin 的原小程序请求继续可用。
3. Web 只读路由拒绝 `Sec-Fetch-Site: cross-site`，有 Origin 时仅接受 `ownerOrigin`；无 Origin 的同源 GET 仍必须有有效商家 Cookie 和当前店主授权。GET 不变更业务状态，响应继续 `Cache-Control: no-store`。
4. owner-web 代理只转发所需元信息、商家认证与 `/api/merchant/owner/*`，不转发平台路由。平台写入的 Origin 规则保持只允许 `adminOrigin`，不得因新增 Web 把两个 Origin 对平台写入一并放行。现有跨域平台请求的401/403顺序不改。
5. 登录与退出沿用 `app.ts` 的每 IP/路径每分钟20次限流，Bearer/Cookie 两种登录方式共用计数；不通过换传输标记绕过限流。Swagger 为新增路由声明独立 `merchant_session` Cookie 认证，原 Bearer 与平台 Cookie 声明保留，不宣称自动生成文档等于已经通过权限验收。

不同端口不能当 Cookie 隔离保障。本地两个 Web 可能收到同主机的两种 Cookie，服务端必须按路由选取身份；正式部署应使用独立 Web 主机及各自受限的同源代理，不共享父域 Cookie。W01 不部署生产。

### 3.4 对既有行为的实际调整

| 调整 | 原行为、理由与兼容口径 |
|---|---|
| 开发登录的浏览器 Origin 收紧 | 原商家开发登录没有专门的 Origin 拒绝逻辑；新增 Cookie 入口后，对带外站 Origin 的旧登录分支也返回403，避免浏览器绕过同一登录入口的防护。无 Origin 小程序、合法平台测试 Origin 和原严格输入保持兼容；该安全变化单独增加 HTTP 行为测试 |
| `pnpm check` 纳入 e2e 与 owner-web 构建 | 原命令不执行 e2e；为满足本次完整检查要求扩展验证范围，保留已有测试和构建，CI 相应去除重复运行 |

其余 T01–T05 公开业务行为保持不变；新增 Cookie 传输与 owner 查询为增量。日结 SQL 提取为内部 `readDailySummary`，批准记录映射提取为 `approvalSummary`，使两端读取同一口径；旧金额、日期、403 语义及断言保留。`health/meta` 的 `T05` 继续表示业务基线，W01 通过 Swagger 独立标记。

## 4 Module、Interface 与权限

在 `packages/business` 增加店主管理查询 Module，公开 Interface 收敛为「列出本人店主门店、读取本店日结、读取本店批准记录」。先用真实 PostgreSQL 从这个 Interface 证明行为，再加入 Controller。复用 `Onboarding.authenticate`、现有门店授权/锁和日结查询实现；需要共享查询时在原 Module 内集中实现，不复制金额、日期或权限规则。

已确认并实现的 HTTP Interface：

| 方法与路径 | 结果与权限 |
|---|---|
| `POST /api/auth/merchant/development` | 增加上述 Cookie 传输分支，仍仅开发模式可用 |
| `POST /api/auth/merchant/logout` | 增加上述 Cookie 注销分支 |
| `GET /api/merchant/owner/stores` | 返回当前有效 `owner` 关系的门店，复用 `StoreSummary`；无授权返回空数组 |
| `GET /api/merchant/owner/stores/:storeId/daily-summary/:day` | 当前店主读取 `DailySummary`，日期沿用 `dailySummaryDay` 校验 |
| `GET /api/merchant/owner/stores/:storeId/price-approvals` | 当前店主读取批准列表；在 contracts 扩展含订单归属和列表范围的响应，复用 `PriceApproval` |

所有新查询先校验商家会话和当前有效店主关系，再读取租户数据：未登录、过期或已撤销会话返回401 `UNAUTHENTICATED`；无授权、仅收银、已撤权及不存在的有效 UUID 门店，统一404 `STORE_NOT_FOUND`。无效 UUID/日期按契约返回400。门店授权每次查询重新确认，前端隐藏入口不代替服务端校验。

每次业务读取都通过 `withPrincipal`，使用 `salon_runtime` 与事务局部用户/门店上下文；选店不提升 `app.platform_admin`，不调用平台业务 Interface、不使用迁移连接。现有 RLS 允许店员读部分订单/批准数据，新增 Module 仍须额外收紧为店主；不能仅依赖宽于管理权限的 RLS。

**兼容差异**：旧 `inMerchantStore` 在跨店等场景返回403 `STORE_FORBIDDEN`，T04/T05 测试对此有明确断言。新 owner Interface 采用404语义；不得全局替换旧错误或改旧断言来消除差异。若提取共用实现，必须保留旧公开 Interface 的行为。

前端使用 Vite + React + TypeScript + Ant Design，目录、启动和样式习惯对齐 `apps/admin-web`。请求、响应、错误及新增登录/列表契约统一由 `@salon/contracts` 导入；本地 UI 状态可自行定义，不能重复定义网络契约，不能从 business/db 导入规则。批准与日结金额直接展示服务端字符串分，前端只负责格式化。

## 5 数据库与工程接入

本切片实际**零迁移**。现有 `sessions` 足以保存商家 Cookie 的令牌摘要，`store_staff`、`orders`、`order_approvals`、`cash_entries` 和 `waiver_completions` 已提供查询所需数据与运行角色 SELECT 权限；没有新增账号表、日结表或业务状态。

- 不修改 `0001`–`0009`；重放通过现有 `migrate` 的校验和与迁移账本执行，不意味着直接重复运行非幂等 DDL。
- 在隔离测试库先通过既有业务 Interface 创建门店、订单、批准和收款，再执行迁移器并从相同 Interface 重查，证明已有事实保持不变。
- 若实施中发现必须改库，先记录必要性，再增加下一编号迁移，补齐 RLS、`FORCE ROW LEVEL SECURITY`、门店复合外键和 `salon_runtime` GRANT，并验证重放与旧数据兼容；不得隐式改模型或提升运行账号。
- 从最小登录页面开始，随行为接入 workspace、类型检查、构建和 `scripts/dev.ts`。`pnpm dev` 并行启动 PostgreSQL、API、admin-web 与 owner-web，退出/异常清理沿用现有方式。
- `pnpm check` 已包含类型、lint、Vitest、API/两个 Web/双小程序构建和真实 `pnpm test:e2e`。CI 先安装 Playwright Chromium，再执行 check，去除重复执行的 e2e；原 T01–T05 流程继续保留。

## 6 测试 Interface、实施停点与验收

沿用固定提交 `5863806dd4e15c63174bee4e7515a4256792ecfa` 的 [tdd](https://github.com/mattpocock/skills/blob/5863806dd4e15c63174bee4e7515a4256792ecfa/skills/engineering/tdd/SKILL.md) 与 [codebase-design](https://github.com/mattpocock/skills/blob/5863806dd4e15c63174bee4e7515a4256792ecfa/skills/engineering/codebase-design/SKILL.md)。测试仍从以下已沿用的公开 Interface 进入；本范围与测试 Interface 已确认，按单个行为观察失败、补最小实现、自查，再进入下一行为，不先批量编写全部测试或脚手架。

| 测试 Interface | 捕获的行为 | 不替代的验证 |
|---|---|---|
| 业务 Module（Vitest） | 有效店主列表、混合店主/收银角色、跨店拒绝、授权变化、日结与批准历史；真实 PostgreSQL | 浏览器 Cookie 和微信上游身份 |
| HTTP（参考 `tests/http.test.ts`） | Cookie/Bearer 兼容、401/404、严格输入、Origin、限流、错误客户端、注销与到期 | 页面切店和数据清理 |
| PostgreSQL 事务/迁移（沿用 `tests/global-setup.ts`） | 实际 RLS、非提权运行角色、连接池上下文恢复、复合外键与迁移后数据保留 | 不用内存数据库或内部调用次数代替 |
| owner-web 页面（Playwright） | 真实页面、HTTP、隔离 PostgreSQL；登录/恢复/退出、空态、切店、日期、历史及错误恢复 | 正式网站微信扫码、原生小程序及真机 |

实施停点依次为：

1. **登录与有效店主门店**：业务行为先红后绿，再逐项验证 Cookie HTTP 分支、Origin/混合凭据/限流、退出失效及旧 Bearer 回归，最后接入能登录并看到授权门店的最小页面。自查账号复用、空态、仅收银不显示、平台无权访问；各新增拒绝行为同样先红后绿。
2. **日结只读**：业务行为先红后绿，复用原有口径；接入 HTTP 和页面，验证跨上海自然日、无交易日期、未核对状态和切店竞态。
3. **批准历史只读**：业务行为先红后绿，再接 HTTP/页面，验证改价与免单、多版本、跨订单排序和范围说明；不增加批准写入。
4. **失效与回归收口**：核对前述拒绝行为在日结、批准入口也成立，任何新增缺口先观察失败再补实现；退出、过期、撤权、跨站、混合凭据及迁移数据保留全部通过后，执行完整 `pnpm check` 和本地启动核验，更新本文的实际结果及界面证据。

必须覆盖的验收场景：

| 场景 | 预期结果 |
|---|---|
| 未登录读取新列表、日结、批准记录 | 全部401；页面回登录，不残留门店数据 |
| 只有商家 Cookie / 只有商家 Bearer 请求平台 GET；合法平台 Origin 下请求平台写入 | 全部401；平台 Cookie 不能用于 owner 查询；页面不发送平台请求 |
| A 店店主猜 B 店编号、只在 B 店有收银授权 | 新查询均404 `STORE_NOT_FOUND`；B 店不在列表、不泄露金额或批准原因 |
| Cookie 恰到服务端到期边界、注销后重放旧 Cookie | 查询401；注销不会撤销其他独立小程序或平台会话 |
| 授权停用或用户停用后使用旧会话 | 重新校验后拒绝，不依赖页面缓存的角色 |
| 外站、空/缺失 Origin 的 Cookie 登录/退出、旧登录分支带外站 Origin、跨站 GET、自定义头与混合凭据 | 按上述策略拒绝；Bearer 无 Origin 的原调用继续通过 |
| 平台/店主 Cookie 同浏览器并存，或同一用户另有平台账号 | 新路由固定商家身份；平台路由固定平台身份，互不回退或提升 |
| 日结与批准记录 | 沿用 T04/T05 金额与日期；外部记账不混入现金，免单零实收；批准历史不被当前订单价格覆盖 |
| 迁移器在已有 T01–T05 样本后再次执行 | 原账号授权、订单、批准、凭证与日结仍可读取，RLS 和运行角色权限不变 |
| 完整检查与启动 | `pnpm check` 包含类型、lint、业务/HTTP测试、四个业务入口及 API 构建和全部 e2e；`pnpm dev` 可同时访问两个 Web |

以下为本轮实际执行结果；原 T01–T05 测试一并重跑，未用历史通过次数代替本轮验收。

## 7 已交付行为

### 7.1 本地可用行为

- `apps/owner-web` 已实现开发登录、刷新恢复、有效店主门店列表、切店、退出。Cookie 不暴露给脚本，Web 不持久化 token，不请求平台端点；仅收银身份看到空态。
- 基础日结按上海营业日展示现金实收、服务消费、外部款实收/记账与免单原价，直接读取 T04/T05 的同一查询。错误可重试；切店、切日期、会话失效时清除旧结果。
- 改价与免单批准记录展示独立版本、原价、前次/批准应付、原因、时间及批准人编号，最多最近100条；无记录显示空态，有更早记录时明确提示。没有批准、配置或退款写入入口。
- `OwnerManagement` 三个公开方法均经现有商家认证及 `withPrincipal`，新门店查询统一404；服务端每次重查有效店主关系。旧 Bearer 与平台会话仍独立，退出仅撤销当前商家会话。
- 新端已接入开发启动、构建、Swagger 和完整检查。无数据库迁移，未修改 `0001`–`0009`；没有新增平台权限或提权查询。

### 7.2 逐行为 TDD 与停点

每一行完成对应失败测试、实现、通过和兼容自查后，再推进下一行为。失败输出为当时实际观察，不用新增测试的数量代替红灯证据。

| 行为 | 实际观察的失败 | 最小实现与自查 |
|---|---|---|
| 本人有效店主门店 | `OwnerManagement` 尚未提供构造/公开方法 | 增加 Module，在 RLS 上下文过滤当前店主；混合店主/收银角色、他店和未登录断言通过 |
| 浏览器 Cookie 登录 | 期望仅 `expiresAt`，实际仍返回 Bearer token | 原登录增加 Cookie 传输分支；保留无标记旧响应，核验 HttpOnly/SameSite |
| Origin 与 Cookie 退出 | 非法 Origin 登录/退出得到200，期望403 | 增加精确 Origin、JSON、冲突凭据与跨站检查；注销后旧 Cookie 查询401 |
| 最小 Web 登录流程 | 5184 连接被拒绝，应用尚不存在 | 增加最小应用及隔离 e2e 服务；登录、恢复、切店、退出真实页面通过 |
| 日结查询与页面 | 业务方法不存在；HTTP 路由404；页面缺少日期输入 | 共用日结 SQL，再接 Controller 和 UI；跨上海自然日、他店拒绝、失败重试通过 |
| 批准历史与页面 | 业务方法不存在；HTTP 路由404；页面缺少批准页签 | 复用批准映射、限制最近100条，再接 HTTP 和表格；102条截断、多版本及空态通过 |
| 服务端到期边界 | 注入测试时钟后会话仍可查询 | 将应用时钟传给既有身份 Module；到期时三个新查询均401 |
| Swagger 会话说明 | 文档缺少 `merchant_session` scheme | 注册独立 Cookie scheme 并标记新查询，保留原安全 scheme |
| 退出后的旧响应 | 延迟门店列表返回后，已退出的管理页面重新出现 | 增加会话代次校验；旧响应不能恢复管理页面 |

继承能力（迁移重放、限流、严格输入、Secure、已有撤权/退出行为）补充的是回归测试：首次即通过的项目不声称经历红灯。最后补查“服务端先撤销、页面再退出”也由既有幂等退出直接通过，无需改写注销规则。

完整检查还发现并修正了 Swagger Cookie scheme 的 TypeScript 配置错误。新增退出回归起初单独登录，使整个 e2e 套件累计超过原有每分钟20次登录限制，后续旧开单测试收到429；将此断言合入已有登录场景后复验，未关闭或提高限流。HTTP 用例独立验证 Cookie/Bearer 共用该上限。

### 7.3 验证结果与操作入口

2026-11-13 本机执行 `pnpm check`，覆盖类型、lint、66个 Vitest 测试、API/两个 Web/双小程序构建和11个 Playwright 场景。Vitest 使用真实嵌入式 PostgreSQL，W01 新增15个业务/HTTP用例；Playwright 新增5个场景，使用真实页面、HTTP及独立数据库，网络失败和延迟场景明确由测试注入。完整结果以检查日志为准，CI 配置已同步但没有声称远程 CI 已执行。

| 最终检查项 | 实际结果 |
|---|---|
| `pnpm check` | 退出码0，完整通过 |
| TypeScript / ESLint | 通过 |
| Vitest | 10个文件、66个测试通过 |
| 构建 | API、admin-web、owner-web、merchant-mini、customer-mini 全部通过 |
| Playwright | 11个场景全部通过，包含原 T01–T05 的6个场景 |
| 文档与本地启动 | README及docs/01、02、03、09本地链接、围栏、编码、表格检查通过；3100/5173/5174均可访问 |

测试文件：[业务与迁移](../tests/owner-management.test.ts)、[HTTP与会话](../tests/owner-http.test.ts)、[浏览器](../tests/e2e/owner-web.spec.ts)。迁移测试先产生门店、订单、批准和收款，再两次运行迁移器，核对记录与日结不变，并断言运行角色无超级用户/绕过 RLS 权限、事务内未提升 `app.platform_admin`、跨店记录不可见。

本轮验证环境：Windows、Node.js 22.23.4（在项目允许范围内）、pnpm 11.25.0、PostgreSQL 18.6；既有 CI 固定 Node.js 24.22.1。`pnpm dev` 已实际启动，API `3100`、平台 `5173`、店主 Web `5174` 均响应；测试使用独立的 `3110/5183/5184`，不写入开发数据库。

打开 [店主 Web](http://127.0.0.1:5174)，填写与商家小程序相同的开发身份，例如开发店主 A 对应 `owner-a`、B 对应 `owner-b`。只有已领取的有效店主授权会显示；页面不会创建示例门店或自动领取授权。现有开发库不需新增迁移，重启 `pnpm dev` 即可加载新端；`OWNER_ORIGIN` 默认 `http://127.0.0.1:5174`，改变访问源需同步配置。

界面证据均来自隔离测试库：[日结](assets/w01-daily.png)、[批准历史](assets/w01-approvals.png)。宽表在较窄窗口可横向滚动，订单/批准人编号的完整值可通过单元格悬停查看。

## 8 已知限制

- 正式微信扫码登录所需的开放平台网站应用资质与配置尚未落实。当前仅通过 `/api/auth/merchant/development` 模拟同一商家身份；不能视作正式网站登录或小程序真机验收通过，也不能用开发 identity 自动绑定未来网站身份。非开发模式不显示身份输入，开发登录接口返回404。
- 开发登录只使用已有门店授权；Web 本轮没有领取授权或管理员开店入口。未授权账号显示空态，需先通过既有 T01 流程授权。
- W01 只读取 T04/T05 基础数据，不代表完成日结确认、渠道对账、退款审批、自动收款或真实退款；批准列表仅最近100条，无分页、搜索或导出。
- Cookie 防护、HTTP兼容、新查询与界面已完成本地验证；正式域名/HTTPS部署、网站身份关联与真机登录仍需单独记录后续验证结果。生产启动保护保持不变。
- 当前工作目录无 Git 元数据，沿用现状，不创建提交或 PR。
