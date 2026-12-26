# 09 · 内容安全、搜索和对外展示
## 可见性
PublicTopic = 站点已公开且分区可读、主题 published、无隐藏或撤下。PublicReply 还要求父级公开、回复 published。折叠只允许详情主动展开，自动摘要、通知摘要、搜索、热评、采纳、RSS、MD、OG、JSON-LD 全部剔除。私有预览独立 DTO，private,no-store。公开路由不得把隐藏正文塞到 RSC 串、alt、缓存、前端状态或 JSON。撤下事务先切权限，异步再删索引；包括文件下载在内的每次请求实时复核。禁止把正文页面和受控附件置于无鉴权的 CDN 长缓存。
 
## 编写、链接与文件
markdown-it 禁 HTML、内联事件、脚本协议、iframe 和远端图片。外链按 WHATWG URL 规范化，只收 http/https，无用户信息，控制字符、混淆协议、禁止域和异常端口拒绝。正式使用 /jump/{ref}，/jump?to= 为兼容入口，完整规范按 19。确认页只展示转义后的完整主机、国际域名 ASCII 表示及确认按钮，不服务端抓取、不自动 302。目标链接 rel="ugc nofollow noopener noreferrer"、no-referrer，不透传站内参数。域名黑名单匹配完整标签边界。页面禁索引，不记录 query。
 
服务端 Shiki 按支持语言白名单，单块 ≤20 KiB 且全文最多 20 块高亮，多出转纯文本。双主题 token 转受控 class，行号不入复制，复制源文本并提示结果。TOC 取 H2/H3，去重生成锚点，禁止 DOM clobbering。最终 HTML 经服务端允许列表消毒，禁止任意 style、事件、SVG 和危险 URL。缓存键含正文版本、渲染版本。预览与正文一致。
 
图片只接 JPEG、PNG、静态 WebP。检查实际字节、签名、解码、最大 20 MP、边长 8192、大小和所有权，限制并发，拒动图及压缩炸弹。重新编码去 EXIF，长边 2048，头像 256 与 64，各存尺寸和 alt；Logo、OG 用独立规格。随机不可预测键，禁止路径拼接任意用户输入。先 quarantined 后 ready，发布时绑定引用，未绑定原件仅本人读。24 小时无引用且无草稿保护清理。每条引用检查父资源可见性，返回正确 Content-Type 与 nosniff；移除最后引用即拒绝读取。桶无 public ACL。迁移先双读、增量复制、校验摘要和计数、停写补差，再切主读，留退回窗口。
 
## 搜索及输出
- q 1–80 字，按分类、标签、作者、时间筛，默认相关性再 updated_at,id，35 条。索引仅保存公开主题标题、标签、正文纯文本和分区、作者公开名、时间、版本。服务端限制查询，Meili 250 ms 超时回 PG 参数化 ILIKE 转义通配符 + pg_trgm，设 statement_timeout。按可见 ID 回表补足一页，索引旧时不显示未复核的总数和摘要。重建写新索引追增量后原子切换。
- SSR 规范 URL 含真实页号，每页自 canonical，page=1 归一，sort、only_op、站内搜索 noindex，保留普通分页链接及 prev/next。sitemap.xml 索引分站点/分类/主题，每片 10000，lastmod 取实质编辑或新公开回复。robots 区分搜索抓取与训练偏好，具体 UA 配置也继承敏感路径排除。限速在反代执行。robots 不能代替授权。需要读取 noindex 的页面别同时禁止抓取。
- 普通帖 DiscussionForumPosting、可见 Comment、作者、url、时间、标题、text、计数。单个真实问题、允许用户提交多答案、有可见回答时才给 QAPage/Question，按真实采纳填 acceptedAnswer，未采纳为 suggestedAnswer，未解决不造答案。分页仅标可见内容，BreadcrumbList 与 WebSite 使用当前站名。JSON 序列化转义小于号等危险字符，测试 Rich Results。无排名或收录保证。
- /llms.txt 提供站点定位、公开分类、精华链接和引用规范。/t/{id}.md 与 Accept: text/markdown 在首选 Markdown 且 q>0 时内部重写至 /api/topics/{id}/md。保留原 Vary 并追加 Accept，RSC、预取与通配请求维持原表示。返回 text/markdown UTF-8，YAML 安全序列化题名、作者、分类、标签、规范 URL、时间，正文和采纳/热评摘录附原链接，去掉隐藏内容与未公开对象。/feed.xml 返回最近 20 条公开新主题、绝对链接、转义摘要、稳定 GUID。
- /api/og/topic/{id} 生成 1200×630 PNG，站标、分类、两行标题、作者与站名，本地授权中文字体，隐藏返回 404。静态分享图仅在公开内容渲染失败时回退。第三方已抓取的副本不能承诺同步清除。
