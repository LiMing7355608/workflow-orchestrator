# Smart Library OS V1 · 后续展示优化版

基于原 V1 提交 9e4436c7449a070970e912cc75a1566fa5f29751，由 Dot 在原交付后独立优化展示界面和启动入口。并非历史交付记录，不改变原验收。业务接口、数据库与统计规则沿用真实 V1。

预装 Python 3.11+ 及 backend/requirements.txt 依赖，双击 start.bat 启动浏览器，默认 http://127.0.0.1:8011/；可以设置 LIBRARY_PORT 为其他空闲端口（排除原 V1 8000、V2 63177）。平台或无界面启动用 start.bat --no-browser。stop.bat 只停止本展示副本。首次生成独立模拟数据库，种子20261228，10,000书目、50,000册件、20,000读者、300,000借阅。禁止指向旧库；统计数据实时来自真实API。

源码 frontend/src、backend，预构建页面 frontend/dist。本包不附数据库；初次启动生成。前端重建需按 package-lock.json 安装依赖，并设置 VITE_API_MODE=real、VITE_API_BASE=/api/v1，再执行 npm run build。
