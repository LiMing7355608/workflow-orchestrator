# macOS 桌面发布

在目标架构的 Mac 上用 pnpm 10.15.0 安装锁定依赖，执行 `pnpm desktop:make` 生成本地临时签名包。arm64 和 x64 应分别使用原生环境构建和验证。图标使用项目原有的 PNG 图层，最高 256 像素。

正式发布需在钥匙串配置 Developer ID Application 证书、私钥及 notarytool 凭据。只在有权提交给 Apple 公证的发布机上执行以下命令。凭据内容不要写入仓库。

```sh
MAC_RELEASE=1 MAC_SIGN_IDENTITY="Developer ID Application: 组织名 (团队ID)" MAC_NOTARY_PROFILE="钥匙串配置名" pnpm desktop:make
```

此模式启用强化运行时，将应用压缩后提交给 Apple，装订并验证票据，检查 Gatekeeper 后才生成带 -notarized 后缀的 ZIP。仅分发本次成功构建的公证产物。首次发布前请在干净设备下载解压，验证冷启动、钥匙串读写和退出后端口释放。
