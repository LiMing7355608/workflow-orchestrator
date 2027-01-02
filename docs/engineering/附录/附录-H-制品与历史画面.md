# 附录 H 制品与历史画面

## H.1 如何从一场会议找到两个包

在 demo-projects/smart-library-os 下读取 manifest.json。依次核对会议、V1、V2 三个标识，再打开 runs 下对应目录中的 detail.json。

`meeting-ec4b1702-2f5d-451c-b19b-916e8efc50ce`

`run-my70krft-bf30d492`

`run-iteration-c87d33a7-4cd2-46c0-912d-fa3bc930c420`

V1 的 sourceMeetingId 等于首行，V2 的 parentRunId 等于第二行。V2 的 conditionalDelivery 中，formalRunStatus 为 paused，formalStatus 为 not-accepted，scope 为 local-trial-only。

## H.2 两组 SHA-256

原件值来自 artifacts 中的 originalSha256。公开值来自本次对两个 sanitized-delivery.zip 文件的重算，均与 files 中的 sha256 一致。

`V1 原件  3b3361b53e3684d8e814ef01ebd806aa973e19da2ce8dabb975897de6844cb0b`

`V1 公开  8026c8e76bda5458786494f783da5c597482fba44db35a2a3f0b86bc8a29a17e`

`V2 原件  f1fbd296054f8579d2020d5be01886e915a99427d5e923c255793a8161c7a910`

`V2 公开  9191bfba1a40662dd56fdb580e6c36264f8ea865e8a68709e16cdb2547bd5aca`

只校验了实际提供的副本。原始 ZIP 没有公开，不能用副本摘要推断原件内容完全相同。provenance.json 和 redactions.json 分别记录来源与脱敏范围。

## H.3 V2 的时间顺序

按 UTC，2026 年 12 月 30 日 15:32 第四次候选审查要求整改，15:46:42 记录人工接收，15:46:43 记录条件合并。三条记录的适用范围不同，后两条不能替代前一条所要求的复核。

## H.4 进度和验收范围如何同时核对

图 5 用于定位界面中的条件交付提示。评审人应同时查看该版详情中的正式状态，不能只读进度条。

![图 5　V2 条件交付界面｜2026-12-31，Mac 历史服务，89ebf6a 加本机差异，S17–18](../assets/shot-07.png)

图 5　V2 条件交付界面｜2026-12-31，Mac 历史服务，89ebf6a 加本机差异，S17–18

这是读取历史档案时的画面，没有重新启动原任务。界面可帮助定位版本，决定是否放行仍要查审查意见和接收范围。

## 其他画面如何查阅

素材目录保留 V1 筛选页、V2 候选首页、Mac 客户端状态、档案列表、会议和 V1 运行图。前两张来自公开制品，原采集设备和时间未独立确认。其余由上轮 Mac 浏览器采集。文件来源与可证明范围见素材索引。

[返回速览](../README.md) · [下一节　附录 I 常用接口与副作用](../附录/附录-I-常用接口与副作用.md)
