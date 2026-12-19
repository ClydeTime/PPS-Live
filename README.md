# PPS Live

在 iPhone 浏览器中浏览自己的片库、跨插件搜索、收藏影片和续播。页面由本机代理软件提供，内容来自你导入的 HPP 插件。

本项目由 [Minireel/HGhub](https://github.com/Minireel/HGhub) 演化而来，是其 HPP 插件机制在移动浏览器上的非官方适配，非独创。

## 安装

选择正在使用的代理软件，复制对应的配置链接，按右栏导入并启用。

| 代理软件 | 配置链接 | 安装位置 |
| --- | --- | --- |
| Surge | [模块](https://raw.githubusercontent.com/ClydeTime/PPS-Live/main/dist/PPS.sgmodule) | 模块 → 从 URL 添加 |
| Loon | [插件](https://raw.githubusercontent.com/ClydeTime/PPS-Live/main/dist/PPS.plugin) | 插件 → 从 URL 添加 |
| Quantumult X | [重写资源](https://raw.githubusercontent.com/ClydeTime/PPS-Live/main/dist/PPS.snippet) + [分流资源](https://raw.githubusercontent.com/ClydeTime/PPS-Live/main/dist/PPS.list) | 重写 → 添加远程资源；分流 → 添加远程资源 |
| Stash | [覆写](https://raw.githubusercontent.com/ClydeTime/PPS-Live/main/dist/PPS.stoverride) | 覆写 → 通过 URL 导入，应用到当前配置 |
| Egern | [模块](https://raw.githubusercontent.com/ClydeTime/PPS-Live/main/dist/PPS.egern.yaml) | 工具 → 模块 → 添加 |
| Shadowrocket | [模块](https://raw.githubusercontent.com/ClydeTime/PPS-Live/main/dist/PPS.shadowrocket.sgmodule) | 当前配置 → 模块 → 从 URL 添加 |

1. 开启所用代理软件的脚本或重写功能，以及 HTTPS 解密（MITM）。安装该软件生成的 CA 证书，并在 iOS「设置 → 通用 → 关于本机 → 证书信任设置」中信任。
2. Quantumult X 的重写资源不能携带分流规则，需另行添加上表中的分流资源（`host, pps.com, direct`），并保留入口域名的 Fake IP 处理。
3. 连接代理后，在 Safari 或 Chrome 打开 `https://pps.com`。进入「插件 → 添加订阅 / 插件」，输入订阅地址（本项目维护的订阅：`https://raw.githubusercontent.com/ClydeTime/PPS-Live/main/subscribe/manifest.json`，见 [subscribe/](subscribe/README.md)），勾选并安装信任的内容源。

## 使用

- **首页**可切换内容源和频道，右上角可手动刷新。长简介默认收起，可展开阅读；播放源旁可切换上一集和下一集，同一列表支持播完自动切集。部分线路需要在来源网页播放。从详情返回列表时恢复原来的频道和滚动位置，浏览器返回手势同样有效。
- **搜索**默认查询全部可用插件，也可限定当前插件或多选来源。按插件顺序查询，滚动到结果末尾才继续加载；每批新结果按标题匹配度排列，分组标题标明来源。多来源搜索每个插件最多展示 20 条，单来源搜索可继续分页。
- **我的**直接展示收藏和带进度的观看历史，点历史卡片继续播放；可选择日间、夜间或自动主题，默认跟随系统。成人控制位于页面底部；标记为成人内容的插件默认隐藏，确认开启后可见。

## 性能

页面和脚本都由代理软件在本机返回。入口页每次重新校验，带构建号的样式、脚本和图标由浏览器长缓存，重复打开不再唤醒代理脚本；首页、详情和封面在页面内短时缓存，切换标签页不重复请求内容源。想立即拉取最新内容，用首页右上角的刷新按钮。

## 数据保存在哪里

订阅列表存于代理软件，键名为 `hghub.sub`。观看历史、分集进度、收藏、已安装插件及页面设置存于当前浏览器的本站数据中。

视频实际开始播放后，片库按插件和影片更新历史，保留最近 100 部。Safari 和 Chrome 各自保存记录。想接着看，请用上次观看时的浏览器和同一配置文件。清除该浏览器的本站数据会删除其中的历史和进度，代理里的订阅列表仍会保留。
