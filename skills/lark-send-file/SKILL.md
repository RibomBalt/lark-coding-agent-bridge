---
name: lark-send-file
description: Send a local file to the current Feishu/Lark conversation using the bridge-bound lark_send_file command.
---

# 发送文件

工具命令：`lark_send_file <文件路径>`。只能传一个文件路径；不要传 chat、profile、身份或 thread 参数。

可访问文件范围：

- 当前会话工作目录中的普通文件。
- 当前 `bridge_context.artifactDir` 下由本会话生成的文件。

不要在其他目录、其他会话的 artifact 目录或共享附件缓存中搜索或发送文件。所有路径由 bridge 再次校验；目录、越界符号链接、不可读文件和超过大小限制的文件会被拒绝。`attachments.maxFileBytes` 默认是 25 MiB。

用户显式发送 `/file ...` 时，bridge 先做精确匹配；无法唯一匹配时，你可以根据原始线索在上述范围内查找。只有唯一确定文件后才调用 `lark_send_file`，有歧义就向用户澄清。

用户只是让你生成文件、没有明确要求发送时，先询问是否要发送，再调用工具。发送失败时说明错误并给出可行的下一步，不要尝试绕过工具直接上传。
