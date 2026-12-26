# 10 · 邮件服务与交付
mail/catalog.json 给出触发器、主题、正文、操作和变量。layout.html 与 layout.txt 为共用壳，preview.html 是离线示例。业务以目录 ID 的封闭枚举选模板，中文纯文本和 HTML 必须同时生成。标题禁止 CRLF，正文及变量一律转义。链接来自固定 APP_URL 与预定义路由，令牌仅出现在必需的链接，CTA 同时有可复制纯文本地址。无脚本、跟踪像素、外部字体或必须下载的图片。品牌文字采用当前站名。模板版本由任务记录，不能在后台注入任意 HTML。
 
## 配置及操作
所有者表单 host、port、连接模式、username、write-only password、fromName、fromEmail、replyTo、超时和速率。465 implicit TLS 或 587 强制 STARTTLS，证书与主机校验开启。生产拒绝明文，开发 Mailpit 限隔离网络。限制目标至运维允许的域名和端口，解析与连接均阻断未批准内网/元数据地址。空密码表示保留，显式清除要重认证。密文 AES-256-GCM 独立随机 IV、key_id、配置名作 AAD，密钥在 secret 管理；轮换先新写旧读、重加密验收再移除旧钥。测邮只向已验证的操作者地址，后台显示连接、TLS、认证、SMTP 接收阶段和请求号，日志脱敏。
 
## 异步投递
- 业务事务写 outbox，幂等键为 event_id + recipient_id + template。令牌用摘要核验，队列短期投递载荷单独加密，成功、取消、到期立即删除密文。安全链接重发生成新令牌、作废旧令牌及旧任务。禁把凭证明文写邮件日志、主题、追踪或死信。欢迎与种子欢迎互斥。
- queued → sending → accepted / retry_wait / failed / unknown / suppressed。SMTP 2xx 只代表接收，未确认不写已送达。临时错误按 1、5、30、120 分钟重试，过期不重试。永久错误转人工，DATA 后断线记 unknown，先查提供方再决定重试。固定 Message-ID 便于追查。无签名退信接口时以人工核实，硬退信或投诉加入抑制，提供站内安全提示与换邮。
- 认证邮件每邮箱每目的至少 60 秒、每小时 5 次，每来源每小时 30 次。必要安全/治理不允许营销退订。互动邮件默认关，明确开启后选即时或每日当地 09:00 合并，发送前重读偏好、收件地址、屏蔽、目标可见性。邮件底部提供管理偏好；一步退订仅对应类别，凭证签名且幂等 POST，浏览器 GET 只确认。无营销群发功能。
- 上线准备 SPF、DKIM、DMARC 与 From 域对齐，检查实际收件头，在 Gmail、Outlook、Apple Mail 各验亮暗、纯文本、窄屏和禁图。Mailpit 只覆盖本地渲染与 SMTP 协议。投递账户和 DNS 均由站点独立配置。

 
渲染约定为先将 catalog 的单花括号命名字段一次性替换为文本，路径变量分别按路径段或参数编码，严禁二次模板解释。之后将 subject、body、cta、url、siteName 和 footer 填入双花括号模板。footer 用纯文本列示实际站务邮箱，选订邮件增加完整偏好 URL。{time}、{expiresAt} 与 {effectiveDate} 按站点时区显示。HTML 使用文本和属性对应的转义规则，纯文本使用未 HTML 编码的安全文本。变量缺失时终止发送并记模板错误。预览中的 example.invalid 和静态按钮只作展示。

## 成长与活动
新增七类模板，level_up 和 task_ready 读取 growth 偏好，活动审核、流标、中奖、到期和履约读取 giveaway 偏好，两组默认 off，可选 instant。站内必要通知仍保留。按活动、奖品分配 ID、轮次、收件人、事件去重。领取 URL 的 id 为活动 ID，实际提交从本人分配记录解析 awardId。发信时重新检查未领、到期及账户状态。邮件不含兑奖码、地址、电话或第三方领奖链接。

## 1.2 身份与活动
任命邀请和权限变更为必要管理邮件。楼主申请结果使用 moderationUpdates 偏好，默认 off；评论资格变化及主题关联请求沿用 giveaway 偏好，默认 off。五项均有站内通知，变更只发一次。直接发布时的报名成功优先使用原位提示，不重复发送邮件。
