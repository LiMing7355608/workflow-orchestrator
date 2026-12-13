# 桌面模型接口密钥保护

桌面版的自定义 HTTP 模型接口密钥由 Electron 主进程代理加解密。Windows 使用随包的原生辅助程序直接调用当前账户 DPAPI；其他系统使用 Electron `safeStorage`，不降级到明文。编排服务仍在独立 Node 子进程，只通过启动方的专用 IPC 通道请求加解密；不开放客户端或渲染进程加解密接口。服务按需在内存中取出密钥，并只对匹配的协议和规范化服务地址发起请求。

每个密文包含原接口 ID、协议与规范化地址。解锁时三项必须匹配；同一地址下也不允许复制其他记录的密文。更改协议或地址会清除旧密钥的绑定，需重新填入。模型接口读取接口只返回密钥存在状态，不返回明文、密文或操作系统错误细节。

## 升级与故障

- 从桌面版首次启动，服务持有既有数据目录锁后，在原 `model-providers.json` 文件上迁移。所有旧密钥均加密成功，才以原子替换方式写回，不建明文备份，接口 ID 与非密钥配置保持不变。失败时保留原文件并禁止使用未迁移密钥，不阻止无密钥接口和本机 CLI。可在系统密钥存储可用后重启或重新保存。
- 操作系统无法加密时，桌面版不会把新密钥降级写成明文。读取密文失败时，调用会明确提示密钥无法解锁，不以空密钥继续发送请求。Windows 换系统账户、机器或重装后如果无法解锁，可重新录入密钥。
- 独立 Web/CLI 服务未启动 Electron，仍保持其原有独立数据目录的密钥设置行为；不能读取桌面密文，也不应使用桌面数据目录。相同地址下的元数据更新不会覆盖已有密文为明文。
- Windows 使用当前操作系统账户的 DPAPI；这不是对同一账户下恶意进程、已解锁内存或已拥有账户权限操作者的防护。旧外部备份、历史磁盘块和用户自行复制过的配置不在迁移范围内。Linux 无系统密钥存储时，不接受 Electron 的 `basic_text` 回退。当前只验证 Windows。

固定版本的 Electron 在全新 Windows 资料目录下可能尚未将 Chromium 加密密钥写入磁盘，第一次迁移后立即终止进程会令该批密钥无法解开。直接使用 DPAPI 不依赖这层文件；辅助程序只接收定长限制的匿名 stdin/stdout，命令行仅传操作类型，不通过 Shell 调用，不输出错误细节，使用与启动徽标相同的 .NET Framework 构建链。

参考：[Microsoft ProtectedData](https://learn.microsoft.com/en-us/dotnet/api/system.security.cryptography.protecteddata) · [Electron safeStorage](https://www.electronjs.org/docs/latest/api/safe-storage) · [Node 子进程 IPC](https://nodejs.org/api/child_process.html#optionsstdio)
