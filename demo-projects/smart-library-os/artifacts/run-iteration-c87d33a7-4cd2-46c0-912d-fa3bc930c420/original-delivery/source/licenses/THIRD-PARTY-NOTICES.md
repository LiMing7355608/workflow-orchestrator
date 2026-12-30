# Smart Library OS V2 离线候选包 · 第三方许可证与来源清单 (THIRD-PARTY-NOTICES)

本候选包运行时的本地资源全部随包：V2 前端为纯 ES Module + 静态 CSS（系统字体栈，无网络字体/图标/CDN/遥测）；legacy Vue 构建产物随包提供（已随包 `frontend/dist` 与 `dist/assets`）。

## Python 运行时依赖（宿主 Python 3.11+，版本锁定于 backend/requirements.txt）
| 包 | 版本 | 许可证 | 许可证文件 |
| --- | --- | --- | --- |
| annotated-types | 0.6.0 | MIT License | LICENSE |
| anyio | 4.10.0 | MIT | LICENSE |
| certifi | 2025.11.12 | MPL-2.0 | LICENSE |
| click | 8.2.1 | BSD-3-Clause | LICENSE.txt |
| fastapi | 0.166.0 | MIT | LICENSE |
| h11 | 0.16.0 | MIT | LICENSE.txt |
| httpcore | 1.0.9 | BSD-3-Clause | LICENSE.md |
| httpx | 0.28.1 | BSD-3-Clause | LICENSE.md |
| idna | 3.11 | BSD-3-Clause | LICENSE.md |
| iniconfig | 2.1.0 | MIT | LICENSE |
| packaging | 25.0 | Apache Software License; BSD License | LICENSE, LICENSE.APACHE, LICENSE.BSD |
| pluggy | 1.5.0 | MIT | LICENSE |
| pydantic | 2.12.4 | MIT | LICENSE |
| pydantic-core | 2.41.5 | MIT | LICENSE |
| pytest | 8.4.2 | MIT | AUTHORS, LICENSE |
| pyyaml | 6.0.3 | MIT | LICENSE |
| sniffio | 1.3.0 | MIT OR Apache-2.0 | LICENSE, LICENSE.APACHE2, LICENSE.MIT |
| starlette | 1.10.0 | BSD-3-Clause | LICENSE.md |
| typing-extensions | 4.15.0 | PSF-2.0 | LICENSE |
| typing-inspection | 0.4.2 | MIT | LICENSE |
| uvicorn | 0.56.0 | BSD-3-Clause | LICENSE.md |

Python 解释器本身（CPython 3.11+，含 SQLite）不在包内分发，由宿主提供；其许可证为 PSF-2.0。

## npm 依赖（仅随 legacy Vue 构建产物 dist/assets 分发，源码位于 frontend/）
| 包 | 版本 | 许可证 | 许可证文件 |
| --- | --- | --- | --- |
| @element-plus/icons-vue | 2.3.2 | MIT | LICENSE |
| dayjs | 1.11.23 | MIT | LICENSE |
| echarts | 5.6.0 | Apache-2.0 | LICENSE, NOTICE |
| element-plus | 2.14.10 | MIT | LICENSE |
| lodash-es | 4.18.1 | MIT | LICENSE |
| vue | 3.5.30 | MIT | LICENSE |
| zrender | 5.6.1 | BSD-3-Clause | LICENSE |

V2 生产前端（v2/ui/**）不使用上述 npm 包，亦无任何运行时第三方前端库（图表为手写 SVG）。

## 许可证原文位置
- `licenses/python/<name>/*`：对应 Python 发行包 dist-info 中的 LICENSE/NOTICE 原文。
- `licenses/npm/<name>/*`：对应 node_modules 包中的 LICENSE/NOTICE 原文。
