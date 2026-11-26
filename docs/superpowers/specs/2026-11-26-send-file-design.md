# 文件发送功能设计

## 意图

允许用户在当前飞书/Lark 会话中请求发送本地文件，也允许 agent 把代码生成的 artifact 发回该会话。用户可以使用 `/file <路径、文件名或线索>`。文件必须通过统一的 `lark_send_file` 入口发送。

## 目标

- `/file` 先在允许的目录中做确定性匹配；唯一精确匹配时直接发送。
- 无匹配或结果不唯一时，将请求交给当前 agent，使用用户给出的线索在同一允许范围内查找；仍不能确定时询问用户，不猜测文件。
- agent 可以调用 `lark_send_file` 发送其生成的 artifact。
- 消息发到触发请求的当前会话，使用当前 profile 绑定的 lark-cli 身份。
- 通过仓库维护的全局 `lark-send-file` skill 让 Claude/Codex agent 了解工具、可发送目录及调用约定。skill 作为 npm 包资源发布，并由两个 adapter 在每次运行时从 bridge 固定资源路径读取并注入全局 system prompt；不依赖用户当前工作目录中的 skill 发现机制。
- `/file` 请求本身代表用户授权发送该请求最终唯一确定的文件。agent 仅生成 artifact 而用户未要求发送时，发送前必须询问。
- 发送文件大小上限复用 `attachments.maxFileBytes`，不另设上限配置。当前默认值是 25 MiB。
- 文件发送成功或失败后给用户明确反馈。

## 非目标

- 不允许搜索整个机器或任意 profile 文件。
- 不搜索或发送 profile 级共享附件缓存 `media/`。该目录跨会话共享，且当前缓存文件没有足够的会话归属信息。
- 不支持发送目录；只发送普通文件。
- 不增加新的文件大小配置。

## 允许范围与隔离

可发送来源仅有：

1. 当前会话有效工作目录：会话配置的工作目录，未设置时回退到 profile 默认目录。
2. 当前会话专用 artifact 临时目录：位于当前工作目录的 bridge 管理子目录中，按 chat/topic scope 分开，供 agent 写入代码生成结果。

若多个会话共用工作目录，普通工作目录搜索必须排除整个 bridge 管理的 artifact 根目录，再单独加入当前会话的 artifact 子目录。这样其他会话的 artifact 不会通过共享工作目录被匹配或发送。

Bridge 的精确匹配和 `lark_send_file` 必须解析真实路径，确认其属于当前工作目录，或当前会话专属 artifact 子目录。若真实路径位于 bridge 管理的 artifact 根目录下，则必须进一步确认它属于当前 scope 的子目录；工作目录根权限不得覆盖这条排除规则。不得通过 `..`、符号链接或路径别名越界。发送前检查普通文件状态和大小；文件超过 `attachments.maxFileBytes` 时拒绝发送。允许范围之外的路径应返回简短说明，不继续搜索系统其他位置。

LLM fallback 通过全局 skill 和 system prompt 被要求只在上述范围内搜索，并使用 `lark_send_file` 发送。此为 agent 行为约定，不承诺在现有 `danger-full-access` 模式下强制限制其所有 shell 访问或直接调用 lark-cli 的可能性。

Artifact 目录信息（至少绝对路径）注入每次 agent 请求的 `bridge_context`。该目录仅对应当前 chat/topic scope，避免同一 profile 下不同会话共用 artifact 区域。目录按需创建，发送后保留文件；每个普通文件按自身最后修改时间计算，超过 7 天后自动清理。清理不得跟随符号链接，且只能遍历 bridge 管理的 artifact 根目录并删除其中过期普通文件与空目录。

## `/file` 行为

1. 解析 `/file` 后的原始参数，保留可用于路径解析的空格和引号语义。
2. 若参数显式包含路径分隔符，先按显式路径解析并在允许根目录内做精确路径匹配；否则按文件名匹配。唯一精确路径优先于同名文件；文件名必须在普通工作目录（排除 artifact 根目录）和当前会话 artifact 子目录的联合范围内唯一。
3. 唯一精确匹配时，直接调用统一发送入口。
4. 没有精确匹配或精确匹配不唯一时，将原始请求路由给 agent；agent 只能在同一允许目录范围内搜索。
5. Agent 找到候选文件后，用 `lark_send_file` 发送。若候选不唯一或找不到，应询问用户或说明未找到；不能选择相似项后静默发送。明确的 `/file` 请求授权对唯一解析结果发送，不再重复确认。

显式路径先于文件名匹配；大小写规则、隐藏文件处理和搜索深度由实现者确定，但必须保证唯一性；任何非唯一结果都不能被当作精确匹配。

## `lark_send_file` 接口

向 agent 提供可调用的 `lark_send_file` 命令/工具适配器。调用参数只接收文件路径，不接收可由 agent 指定的 profile、chat 或 thread。adapter 在启动当前 run 时通过不可伪造、短时有效的 run-scoped 绑定，将发送工具关联到可信的 profile、chatId、threadId 和回复锚点；发送服务校验该绑定后，使用当前 chat 和 topic 语义发送。不能仅依赖 agent 可覆盖的普通命令行参数决定收件人。发送服务复用统一路径校验、大小校验、profile lark-cli 调用、错误归一化和日志记录。实现可以复用 lark-cli 的文件消息上传能力；不得要求 agent 手写上传 API 请求。

通过随 npm 包分发的全局 `lark-send-file` skill 和全局 system prompt 说明工具的存在、使用时机、参数、目录范围及失败处理；skill 文件必须列入包发布文件，并由 Claude/Codex adapter 从与当前工作目录无关的固定位置加载。

文件发送沿用当前 bridge 用户/聊天访问控制，不增加逐文件二次确认：显式 `/file` 请求是用户授权；对没有明确发送意图的 agent run，agent 必须先询问。lark-cli 以 bot 身份发送时需要飞书应用获批 `im:message:send_as_bot` scope。项目不增加静态 profile 配置项来记录此 scope；如果实现自动权限引导，可复用现有增量 scope grant link 能力，并在缺 scope 时返回开放平台授权链接。

发送服务应在调用 lark-cli 前重新验证路径范围与大小，并安全传递路径参数，避免 shell 字符串拼接。日志不得记录文件内容或敏感路径之外的内容；用户反馈包含可操作的错误原因。

## 方案比较

1. **仅由 agent 执行 `/file` 和发送**：改动少，但不能保证精确匹配直发，也容易让大小、路径和收件人约束依赖模型提示。
2. **Bridge 精确匹配，agent 兜底，共用发送服务**：bridge 先确定性匹配；无匹配或歧义时交给 agent；两条路径最终调用相同的文件发送服务。选择此方案，因为它满足精确匹配直发，同时集中实施安全约束。

## 验收标准

- 当前会话工作目录或 artifact 目录中有唯一精确匹配时，`/file` 不启动 agent 搜索并直接发送。
- 无匹配和多重精确匹配会转交 agent；全局 skill 和 system prompt 要求 agent 只在允许目录内查找（软约束）。
- 文件路径越界、目录、无权限文件、不可用路径和超出 `attachments.maxFileBytes` 的文件均不会上传。
- LLM 选择的文件和 `/file` 直接匹配的文件走相同校验与发送实现。
- 发送目标固定为当前 chat；topic 会话按当前线程/会话语义处理。
- agent 能在上下文中看到本会话 artifact 目录并向其中写入文件；该目录与其他会话隔离。
- artifact 文件在 7 天内可发送，超过 7 天由清理任务移除。
- 发送失败时向用户返回可理解的错误；成功时确认发送的文件名。

## 设计阶段保留给实现者的决定

- 选取 `lark_send_file` 的最小 agent 可调用接口及 run-scoped 绑定的具体传输方式；绑定不得允许 agent 更改目标 profile/chat/thread。
- 选取当前会话 artifact 目录的稳定命名方式及跨平台路径处理。
- 确定 agent 在当前 CLI 权限模式下如何写入 artifact 目录，并确保上下文路径真实可用。
- 设计安全的 artifact 过期清理调度；按普通文件 mtime 清理，不跟随 symlink，清理不得越出 bridge 管理的目录。
- 为逐层行为增加单元和集成覆盖，包括命令匹配、范围校验、大小限制、agent fallback 和发送失败。

## 飞书应用权限

文件发送通过当前 profile 绑定的 lark-cli bot 身份执行。官方 lark-cli 的 bot 消息发送权限要求 `im:message:send_as_bot`；应用必须已获该 scope，且 bot 在目标群中或与私聊用户已有关系。项目现有 lark-cli profile projection 从 bridge 配置生成 App ID / App Secret 配置，不需要新增本地 scope 字段。缺少 scope 时应清晰呈现 lark-cli 的权限错误；若实现主动授权引导，可复用 `requestScopeGrantLink` 并只请求缺少的 scope。

## 私有版本部署与 bot 身份继承

发布时可用私有 Git 构建产物替换全局安装的 npm 公版，但必须沿用原机器用户、`LARK_CHANNEL_HOME`（默认 `~/.lark-channel`）和 profile 名称。App ID、App Secret/secret reference、profile lark-cli 目录和开放平台应用均保留；不得重新创建应用、删除 profile 或执行 profile purge。部署前备份状态目录；停止现有 service，安装固定 Git commit 构建的私有版本，然后用原 profile 执行 `start`，使 daemon/service 指向新 CLI 并重连。启动流程继续使用原有 lark-cli profile projection 与私有配置目录。
