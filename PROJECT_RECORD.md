# 项目归档记录

- **项目名称**：Music Downloader（云音乐曲库 / 网易云音乐搜索、解析与服务端本地曲库）
- **归档日期**：2026-12-20
- **项目状态**：已完成并归档；本地 Docker 容器已停止，无残留容器
- **GitHub 仓库**：<https://github.com/gametop0001/music-downloader>（公开）
- **项目目录**：`/home/kbw/Project/all/music-downloader`
- **默认分支**：`main`

## 项目目标

做一个可部署在 Docker 上的网页服务：在网页中搜索/解析歌曲后，将歌曲（音频、歌词、封面）下载并保存到**服务器本地磁盘**形成曲库，支持在线播放与曲库管理，而非仅下载到浏览器所在设备。

## 最终交付物

| 交付物 | 位置 / 说明 |
| --- | --- |
| 源码仓库 | `/home/kbw/Project/all/music-downloader`，已推送至 GitHub `main` |
| 发布压缩包 | `/home/kbw/Project/all/music-downloader-1.0.0.tar.gz` |
| 压缩包校验文件 | `/home/kbw/Project/all/music-downloader-1.0.0.tar.gz.sha256` |
| 本机曲库目录 | `/home/kbw/Downloads/Music_down`（未入库 Git，由本机 `.env` 的 `MUSIC_HOST_DIR` 指定） |
| 部署文档 | `README.md`（含目录锚点、从零部署流程、Docker Compose / docker run、环境变量、API、FAQ） |
| 环境变量示例 | `.env.example`（本机实际 `.env` 已被 Git 与发布包忽略） |

## 主要功能

- 网页端四个标签页：搜索歌曲、单曲解析、歌单解析、我的曲库
- 支持 8 档音质（standard / higher / exhigh / lossless / hires / sky / jyeffect / jymaster）
- 异步服务端下载任务队列（最多 2 并发，其余排队），实时轮询任务状态
- 每首歌保存为 `<曲库目录>/<歌曲ID>/`：`audio.<ext>`、`lyric.lrc`、`cover.<ext>`、`meta.json`；先写临时文件再原子替换
- 我的曲库：列表、在线播放（HTTP Range 拖动）、查看歌词、删除（幂等）
- 音乐风格深色 UI：极光/玻璃拟态、唱片旋转、均衡器动画、底部迷你播放器、移动端响应式
- VIP / 版权受限歌曲返回中文友好提示；支持通过 `UPSTREAM_API` 替换第三方上游接口
- 零运行时依赖（Node.js 内置模块，ESM），Docker 镜像基于 `node:22-alpine`，以非 root 用户 `node`（uid 1000）运行

## 技术架构

- **后端**：`server.js`（单个 Node.js ESM 文件，内置 http/https/fs/stream 等模块）
- **前端**：`public/index.html`、`public/style.css`、`public/app.js`（原生 JS，无构建步骤、无外部 CDN）
- **第三方上游**：默认 `https://blog.ilingku.com/tool/163music/api/`（可通过 `UPSTREAM_API` 覆盖）
- **数据存储**：宿主机本地目录，通过 Docker 卷挂载到容器内 `/data/downloads`
- **默认访问地址**：`http://<服务器IP>:3000`

### 主要接口

- 原有：`GET /api/health`、`GET /api/search`、`GET /api/song`、`GET /api/playlist`，以及兼容保留的 `/api/download/{audio,lyric,cover}`
- 本地曲库：`POST /api/library/download`、`GET /api/tasks/:taskId`、`GET /api/library`、`GET /api/library/{audio,lyric,cover}/:id`、`DELETE /api/library/:id`

## 部署方式

### Docker Compose（推荐）

```bash
docker compose up -d --build
```

- 默认宿主机曲库目录：`./downloads`（映射到容器 `/data/downloads`）
- 可通过 `.env` 的 `MUSIC_HOST_DIR` 指定宿主机路径，通过 `UPSTREAM_API` 指定上游接口
- 本机实际 `.env`：`MUSIC_HOST_DIR=/home/kbw/Downloads/Music_down`
- 完整从零部署流程与自定义路径/端口示例见 `README.md`

### 本机常用命令

```bash
cd /home/kbw/Project/all/music-downloader
docker compose up -d              # 启动
docker compose ps                 # 查看状态
docker compose logs -f            # 查看日志
docker compose down               # 停止并移除容器（曲库文件保留）
curl http://127.0.0.1:3000/api/health
```

## 验证记录

- 网页端完整流程实测：搜索/解析歌曲 → 保存到服务器 → 按钮显示「已入库」→ 我的曲库出现歌曲 → 宿主机曲库目录真实落盘 `audio.mp3 / lyric.lrc / cover.* / meta.json`
- 音频在线播放支持 HTTP Range（206 / 416），歌词与封面接口正常
- 异步任务队列、并发限制、VIP 歌曲友好错误、重复下载覆盖、幂等删除、参数校验与路径穿越防护均已验证
- 从 GitHub 压缩包 / 干净临时目录按 README 的 `docker compose up -d --build` 验证部署成功
- `docker build` + `docker run` 部署方式验证成功
- README 链接、GitHub 实际渲染锚点（39 个目录锚点）均已校验有效

## 变更记录

- `8630fef` Initial commit：网易云音乐搜索下载服务（Docker 部署 + 服务器本地曲库），打标签 `v1.0.0`
- `2fd0a98` docs：文档与配置通用化（支持 `MUSIC_HOST_DIR`、`.env.example`、GitHub 获取方式）
- `6fda7bb` docs：完善 `.env.example` 配置说明
- `e8fbd79` docs：新增 README 从零开始部署完整流程
- `29e64bb` docs：新增 README 目录锚点导航
- 本次归档：新增 `PROJECT_RECORD.md`

## 已知限制与注意事项

- 第三方上游接口可能失效或过期，失效时需替换 `UPSTREAM_API`
- VIP / 版权受限歌曲无法解析，属于上游接口限制
- 服务本身无登录鉴权，不建议直接暴露到公网；如需公网访问请使用 VPN 或带 HTTPS/认证的反向代理
- 曲库数据保存在宿主机目录，不随 Git / 镜像分发；迁移服务器时请同时迁移曲库目录
- 容器内以 uid 1000 运行，宿主机曲库目录需允许 uid 1000 写入
