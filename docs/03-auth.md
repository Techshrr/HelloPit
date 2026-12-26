# 03 · 统一身份、注册与恢复
所有登录入口共用 resolveIdentity、authorizeSession、finalizeRegistration。Google 按钮与 One Tap 共用 google 命名空间。UI 入口见 06，HTTP 定义见 contracts。对照官方链接见 15。

## 会话与本地凭据
- 邮箱 trim，域名 IDNA 转 ASCII，小写比较，本版仅接受 ASCII 本地部分，产品约定本地部分也忽略大小写。原输入单独用于投递，禁止去点或去加号。用户名 ASCII 字母开头，3–24 位字母数字下划线，小写唯一，保留 admin、api、support、system、root、moderator 和所有一级路由。显示名 1–40，不能冒充官方。用户名创建后锁定。
- 密码 15–128 个 Unicode 码点，NFC 后计数和派生，允许空格及粘贴，不 trim、不截断，无强制符号规则。使用本地弱口令与泄露词表，拒绝用户名或邮件等明显密码。Node 异步 scrypt，N=131072,r=8,p=1，salt 16 随机字节，输出 64 字节，maxmem 256 MiB，每任务预留内存并限并发，超载 429。版本化编码保存参数，常量时间比较。不存在用户走等价假校验，旧格式仅在验证正确后重算。
- HTTPS host-only `__Host-of_session`，Secure、HttpOnly、SameSite=Lax、Path=/，只存 32 字节 CSPRNG 的 base64url 值。PG 只存 SHA-256 摘要。空闲 7 日、绝对 30 日，5 分钟粒度续期且不跨绝对截止。管理会话空闲 20 分钟、绝对 8 小时。权限、登录、提权、恢复后轮转。每次鉴权确认 PG session.revoked、expires、users.status 与 auth_epoch，Redis 只缓存非授权资料。单设备撤销写 revoked_at，全端递增 epoch 并撤销所有行，清 Cookie 和缓存。
- 写入校验精确 Origin、绑定匿名挑战或会话的 CSRF 令牌和 Fetch Metadata，OAuth GET 回调使用专门的一次性 state。注销 POST，禁止跨域、禁止开放跳转。returnTo 只允许本地绝对路径白名单，解析后与 APP_URL 同源，拒双斜线、反斜线、控制符、认证回环及多次编码。第三方不可自定回跳。
 
## 邮箱注册
1. /register 填邮箱，可带邀请码。提交前展示数据用途与政策链接。POST register 返回相同 202，发送 verify_email，未建用户、未占用户名、不扣码。命中现有账号仅向原邮箱发送登录提示且受限流。重发只保留最新有效挑战。
2. 验证链接 24 小时。链接统一使用 /verify-email#token=… 或 /reset-password#token=…，无第三方脚本，读取后 history.replaceState 清 fragment，保留内存，可手动粘贴链接尾码。GET 与邮件预览不消费。显式点击确认 POST 校验 token 哈希、用途、到期、状态与目标邮箱，条件更新 used_at。邮件跨设备可完成邮箱注册，在新设备重新输入邀请码。短期 HttpOnly pending Cookie 指向服务端记录，15 分钟有效。
3. /complete-signup 选择用户名、密码（本地必填），确认展示的条款版本与隐私告知，邀请按现行模式处理。失败保留非敏感输入。入站事务见 04。成功后签发新会话 303 回原页，欢迎异步。若响应丢失再次登录，不能再建号。
4. /login 邮箱和密码失败一律「邮箱或密码不正确」，成功后再展示账号限制或二步校验。注册、找回、候补相同响应长度和大致时延，异步发信。存在管理员或已开 TOTP 时先签发 5 分钟受限挑战，未经二步无业务会话。

## 忘记密码、更换与设备
- POST forgot 始终 202「若该地址可用，我们会发送下一步说明」。本地账号邮件 30 分钟单次令牌，绑定 user、purpose、邮箱版本、auth_epoch。纯第三方账号收到使用原提供方登录说明，禁止通过忘记密码静默增设密码。有效链接提交新密码后同事务消耗所有相关重置令牌、改密、撤销全部会话、安全通知，返回登录，不自动登录。双击只允许一次。锁定账号不会因此解除限制。
- 设置页改密须当前密码和已启用的二步。纯第三方增设密码须近期原提供方重新交互认证、二步（如启用）和站内邮箱确认。换邮箱同样须近期认证，向新地址发 30 分钟确认，旧地址即时提醒及完成提醒。完成时复查唯一性与版本，撤销跨设备会话，旧地址所有凭证作废，重新登录。绑定身份不因邮箱变更而重写。
- 近期认证指 5 分钟内完成原凭据验证，管理敏感动作另验 TOTP。TOTP 用成熟库，6 位 30 秒、允许相邻一步、原子拒绝复用时间步，密钥加密。绑定首次正确后才启用，一次展示十枚高熵单次恢复码，仅存摘要。恢复码替代二步后撤销旧会话，强制重绑。丢失全部方式走人工申诉并留证，不凭公开资料降级。最后一位所有者须离线受控恢复流程。
 
## Google / GitHub 按钮
服务端配置每环境独立 Web Client / OAuth App。Google Authorized JavaScript origins 为 APP_URL 的 origin，回调分别为 APP_URL 加 `/api/auth/oauth/google/callback`、`/api/auth/oauth/github/callback`。精确匹配协议、主机和端口。授权屏展示实际应用、隐私和条款地址。Google 使用官方品牌按钮规范，GitHub 使用许可的官方图标。密钥只留服务端。
 
1. POST start 传 intent=login 或 link、returnTo。随机 state、PKCE S256 verifier/challenge、Google OIDC nonce，挑战 10 分钟，绑定预会话、provider、意图和发起用户；多标签分开保存，限制并发。返回授权 URL，客户端整页跳转。Google scope openid email profile，GitHub read:user user:email，不申请仓库内容或离线刷新。
2. callback 校验 provider、浏览器绑定、state、过期和单次消费；取消或失败清挑战，返回登录提示并保留去向。服务端携带固定 redirect_uri、客户端凭据与 verifier 交换 code。禁止记录 query、票据、Authorization 和完整用户资料，网络失败重新开始。
3. Google 用维护中的 OIDC 库，限定签名算法，按官方发现文档与 JWKS 缓存策略验证签名、iss 为 accounts.google.com 或 https://accounts.google.com、aud 为本站 client ID、多受众核验 azp、exp、iat、nonce、非空 sub。新注册 email_verified 必须为真，第三方托管邮箱（非 Gmail 且无受信 hd）再做本站邮件确认。GitHub 用 token 请求 /user 取数值 id 转字符串，始终读 /user/emails 找 verified 且 primary，处理分页和权限拒绝。没有就让用户补邮箱并验证。两者在验证结束即丢弃 access token。仅保留必需字段。
4. 已绑定 provider+subject 的有效账号直接进入登录流程，严禁按本次邮箱覆盖站内邮箱。无绑定且邮箱撞站内账号时要求先登录原账号，再到安全设置发起新的 link 并明确确认，绝不按同邮箱自动合并。无绑定新用户签 pending，不得提前创建。link 须原会话、近期认证、固定用户及回调后二次确认。对方已绑定别处 409，永不转移。解绑锁用户行，与并发解绑串行，不能移除最后一种可用凭据。增删均通知。
 
## Google One Tap
- 默认可配置、无凭据时隐藏。仅未登录、允许第三方身份组件的首页/登录/注册页面加载 `https://accounts.google.com/gsi/client`，外部脚本被阻断、拒绝可选服务、隐私模式、无 Google 会话、浏览器冷却均保留普通按钮。授权按钮可直接走整页授权。退出后调用可用的 disableAutoSelect，本站冷却 24 小时且不强行重新弹出。每标签会话最多主动请求一次，尊重浏览器控制，不依赖 display moment 做业务判断。
- 同源 POST challenge 获取绑定浏览器的随机 nonce 及 challengeId，5 分钟一次。GIS 单次 initialize({client_id,nonce,callback,auto_select:false,cancel_on_tap_outside:true}) 后 prompt()。不要求已弃用的 use_fedcm_for_prompt。回调只将 credential 和 challengeId 以同源 JSON + 自有 CSRF 送至 POST /api/auth/google/onetap。服务端校验 Origin、预会话、CSRF、签名、Google 声明和 nonce，防重放条件消费，复用上面的身份解析。失效时重新发起，拒绝 tokeninfo 作为生产校验。
- 本版不接 GIS 自动跨站表单 POST。若更换为官方 login_uri 模式，应单独实现表单入口，校验 Google 的 g_csrf_token Cookie 和 body 均存在且相等，再验 ID token。禁止在同一路径按缺少字段自动降级。CSP 仅允许 GIS 对应 script、frame、connect、style 来源，先在预发布验证弹窗、FedCM 与 COOP，禁止全站通配。
- 已绑定且无二步可一次点击登录。新用户一次授权进入单屏确认，默认生成可修改用户名，不另问密码。缺码、邮箱验证、条款、二步与封禁规则对所有入口一致。注册页面写「使用 Google 继续」，不承诺所有浏览器一定显示提示。

## 实现补充
安装时先 POST /api/install/enroll 验证认领令牌并返回配对信息及 challengeId，在同一浏览器 POST /api/install/claim 输入令牌、挑战、密码及 TOTP。认领由数据库单例锁保护，一次提交全部初始化结果，失效挑战重新申请。后台业务访问必须已绑定二步。普通账号 reauth 后首次配对独立使用 /api/auth/mfa/enroll。首次设密邮件从 /settings/security/confirm 提交至 /api/auth/password/change，传 token 与新密码并要求近期认证；换邮确认提交 /api/auth/email/confirm。
 
原提供方再验证使用 intent=reauth，绑定待验证的相同 subject 且要求用户交互，无可靠新鲜度证明时追加站内邮箱挑战或已绑定二步。待注册补邮和候补共用 verify-email 的用途分支，禁止把候补证明当成注册资格。/auth/reauth 返回的短效 proof 以 challengeId 承载，限定目的和会话，令牌不入查询串。注销撤销只在受限页面恢复身份，不开放正常会话。登录限流初值每账号 10 次失败/15 分钟，每地址 30 次/15 分钟，TOTP 同挑战最多 5 次，触发后需重新开始。使用通用响应，避免永久锁定。
