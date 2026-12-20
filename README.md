# Music Downloader（网易云音乐搜索 / 解析 / 服务端本地曲库）

一个**零运行时依赖**的 Node.js Web 应用，提供简洁的网页界面，用于搜索歌曲、解析单曲 / 歌单信息，并将歌曲**下载到服务器本地磁盘**形成可播放、可管理的个人曲库。

后端仅使用 Node.js 内置模块，不需要安装任何 npm 依赖。

> 上游资源接口由第三方提供，默认地址：<https://blog.ilingku.com/tool/163music/> ，可通过环境变量 `UPSTREAM_API` 替换。

## 目录

- [功能特性](#功能特性)
- [曲库存储目录](#曲库存储目录)
- [目录结构](#目录结构)
- [从零开始部署流程（完整步骤）](#从零开始部署流程完整步骤)
  - [0. 准备条件](#0-准备条件)
  - [1. 获取项目代码](#1-获取项目代码)
  - [2. 准备服务器本地曲库目录](#2-准备服务器本地曲库目录)
  - [3. 配置环境变量（可选）](#3-配置环境变量可选)
  - [4. 构建并启动](#4-构建并启动)
  - [5. 验证服务](#5-验证服务)
  - [6. 打开网页并下载歌曲](#6-打开网页并下载歌曲)
  - [7. 日常维护与安全提示](#7-日常维护与安全提示)
  - [常见问题速查](#常见问题速查)
- [本地运行](#本地运行)
- [Docker 构建与运行](#docker-构建与运行)
  - [使用 docker build / docker run](#使用-docker-build--docker-run)
  - [使用 docker compose](#使用-docker-compose)
- [获取代码与快速部署](#获取代码与快速部署)
  - [方式一：git clone（推荐）](#方式一git-clone推荐)
  - [方式二：下载源码压缩包](#方式二下载源码压缩包)
  - [部署到其他服务器 / 自定义路径与端口](#部署到其他服务器--自定义路径与端口)
  - [不使用 Compose：docker build / docker run](#不使用-composedocker-build--docker-run)
- [环境变量](#环境变量)
  - [修改下载路径](#修改下载路径)
- [页面使用说明](#页面使用说明)
- [后端 API](#后端-api)
  - [原有接口（保留）](#原有接口保留)
  - [新增服务端曲库接口](#新增服务端曲库接口)
  - [示例 curl](#示例-curl)
- [常见问题](#常见问题)
  - [1. 提示 VIP 歌曲无法解析 / 下载任务失败](#1-提示-vip-歌曲无法解析--下载任务失败)
  - [2. 接口过期 / 全部解析失败](#2-接口过期--全部解析失败)
  - [3. 曲库目录权限不足 / 下载失败（EACCES / permission denied）](#3-曲库目录权限不足--下载失败eacces--permission-denied)
  - [4. 播放器无法拖动进度 / Range 播放异常](#4-播放器无法拖动进度--range-播放异常)
  - [5. 下载速度慢或中断](#5-下载速度慢或中断)
  - [6. 启动时端口被占用或 PORT 非法](#6-启动时端口被占用或-port-非法)
  - [7. `docker build` 失败提示找不到 `public` / 镜像体积异常](#7-docker-build-失败提示找不到-public--镜像体积异常)
  - [8. 重启容器后曲库或任务状态丢失](#8-重启容器后曲库或任务状态丢失)
- [免责声明](#免责声明)

## 功能特性

- **关键词搜索**：按歌名 / 歌手 / 专辑搜索歌曲，支持翻页。
- **单曲解析**：输入歌曲 ID 或链接，获取歌曲信息、歌词、封面与各档位音质的音频地址。
- **歌单解析**：输入歌单 ID 或链接，查看歌单信息与曲目列表，可逐首解析 / 加入曲库。
- **服务端本地曲库**：点击下载后由服务端异步抓取音频、歌词、封面并保存到服务器 `DOWNLOADS_DIR`（本地默认 `./downloads`，容器内默认 `/data/downloads`），形成结构化本地曲库，而非仅下载到浏览器所在设备。
- **异步任务队列**：内存任务表，最多 2 个并发下载，其余排队；可通过任务接口轮询进度，失败时返回中文可读错误。
- **曲库管理**：列出已下载歌曲、在线播放（支持 HTTP Range 拖动进度）、查看歌词与封面、删除歌曲目录。
- **多音质选择**：支持标准、较高、极高、无损、Hi-Res、沉浸环绕声、高清环绕声、超清母带 8 个档位。
- **零依赖 / 容器友好**：仅依赖 Node.js >= 20；提供 Dockerfile 与 docker-compose.yml，内置健康检查，以非 root 用户 `node` 运行，曲库目录通过卷持久化。

## 曲库存储目录

默认下载根目录：本地运行为项目下的 `./downloads`，Docker 容器内为 `/data/downloads`；可通过环境变量 `DOWNLOADS_DIR` 或 Compose 的 `MUSIC_HOST_DIR` 修改。每首歌保存为独立的纯数字 ID 目录：

```text
DOWNLOADS_DIR/
└── <songId>/
    ├── audio.<ext>     # 音频文件，ext 由最终 URL / Content-Type 推断：mp3 / flac / m4a / ogg / wav
    ├── lyric.lrc       # 歌词（可选，存在歌词时生成，UTF-8 文本）
    ├── cover.<ext>     # 封面（可选）：jpg / png / webp / gif
    └── meta.json       # 歌曲元数据
```

`meta.json` 字段：

```json
{
  "id": "186016",
  "name": "晴天",
  "artists": "周杰伦",
  "album": "叶惠美",
  "duration": "02:50",
  "level": "standard",
  "downloadedAt": "2026-01-01T00:00:00.000Z",
  "audioFile": "audio.mp3",
  "audioExt": "mp3",
  "audioMime": "audio/mpeg",
  "audioSize": 4123456,
  "lyricFile": "lyric.lrc",
  "coverFile": "cover.jpg",
  "coverMime": "image/jpeg"
}
```

- 重新下载同一 ID 会覆盖旧目录：先写入临时目录（`.part` 临时文件），全部完成后再原子替换，避免产生半成品。
- 下载失败会清理临时文件，任务状态置为 `error`。
- 歌词 / 封面下载失败不致命，仅记录缺失（`lyricFile` / `coverFile` 为 `null`）。

## 目录结构

```text
music-downloader/
├── server.js            # 后端服务（静态资源、原有解析代理、本地曲库与任务队列）
├── package.json         # 项目元信息（type: module，无 dependencies）
├── public/              # 前端静态资源（index.html、样式、脚本等）
├── .env.example         # 环境变量示例（下载路径、上游接口）
├── .gitignore           # Git 忽略规则（排除 .env、曲库数据与临时文件）
├── Dockerfile           # 容器构建文件（预置 /data/downloads 卷）
├── docker-compose.yml   # Docker Compose 编排文件（默认映射 ./downloads:/data/downloads，可用 MUSIC_HOST_DIR 覆盖）
├── .dockerignore        # 构建上下文忽略规则
└── README.md            # 项目说明
```

## 从零开始部署流程（完整步骤）

下面给出其他人拿到项目后从零部署的完整流程；熟练后可直接跳到「获取代码与快速部署」。

### 0. 准备条件

- 一台可运行 Docker 的服务器（Linux 推荐，macOS / Windows 可用 Docker Desktop）
- 已安装 Docker Engine 与 Docker Compose 插件（参考 <https://docs.docker.com/engine/install/>）
- 服务器可访问外网：用于拉取 `node:22-alpine` 基础镜像及请求上游解析接口
- 服务器不需要安装 Node.js / npm，运行环境已包含在容器镜像中
- 若需从公网访问网页，需放行对应端口（默认 3000），并注意本项目未内置登录鉴权（见第 7 步）

验证 Docker 环境：

```bash
docker --version
docker compose version
```

### 1. 获取项目代码

```bash
git clone https://github.com/gametop0001/music-downloader.git
cd music-downloader
```

不使用 Git 时，可在 GitHub 页面选择 `Code → Download ZIP` 下载解压，或下载 `main` 分支压缩包：

```bash
curl -L -o music-downloader.tar.gz \
  https://github.com/gametop0001/music-downloader/archive/refs/heads/main.tar.gz
tar -xzf music-downloader.tar.gz
cd music-downloader-main
```

### 2. 准备服务器本地曲库目录

默认保存到项目下的 `./downloads`；也可以使用自己的目录（例如 `/srv/music`）：

```bash
mkdir -p /srv/music
sudo chown -R 1000:1000 /srv/music
```

容器内以 `node` 用户（uid 1000）运行，宿主机目录必须允许 uid 1000 写入，否则保存歌曲会失败。

### 3. 配置环境变量（可选）

```bash
cp .env.example .env
# 编辑 .env，按需取消注释并修改：
# MUSIC_HOST_DIR=/srv/music
# UPSTREAM_API=https://新的接口地址/
```

不创建 `.env` 时使用默认配置：宿主机曲库目录 `./downloads`，默认上游接口 `https://blog.ilingku.com/tool/163music/api/`。`.env` 已被忽略，不会提交到 Git。

### 4. 构建并启动

```bash
docker compose up -d --build
```

### 5. 验证服务

```bash
docker compose ps                    # 状态应为 Up ... (healthy)
docker logs --tail 20 music-downloader
curl http://127.0.0.1:3000/api/health
# 预期返回 {"status":"ok",...}
```

### 6. 打开网页并下载歌曲

浏览器访问 `http://服务器IP:3000`：

1. 在「搜索歌曲 / 单曲解析 / 歌单解析」中搜索并解析歌曲；
2. 点击「保存到服务器」，歌曲会异步下载并保存到宿主机曲库目录下的 `<歌曲ID>/`，包含 `audio.<ext>`、`lyric.lrc`、`cover.<ext>`、`meta.json`；
3. 在「我的曲库」中在线播放（支持拖动进度）、查看歌词或删除歌曲；
4. VIP / 版权受限歌曲会提示无法解析，这是第三方上游接口的限制。

### 7. 日常维护与安全提示

```bash
# 停止 / 重启服务（不会删除宿主机曲库文件）
docker compose down
docker compose up -d

# 查看日志
docker compose logs -f

# 更新代码后重新构建部署
git pull
docker compose up -d --build

# 备份曲库：直接复制宿主机曲库目录
cp -a /srv/music /backup/music
```

> 安全提示：本服务没有内置用户登录/权限控制。不建议直接把 3000 端口暴露到公网；如需公网访问，请放在 VPN 内，或通过 Nginx 等反向代理并增加 HTTPS 与访问认证。

### 常见问题速查

- **保存失败（EACCES / permission denied）**：宿主机曲库目录不是 uid 1000 可写，执行 `sudo chown -R 1000:1000 <曲库目录>`；
- **端口 3000 被占用**：修改 `docker-compose.yml` 的 `ports`，例如 `"8080:3000"`，再执行 `docker compose up -d --build`；
- **全部解析失败**：上游接口可能失效，在 `.env` 中替换 `UPSTREAM_API`；
- **VIP 歌曲失败**：属于上游接口限制，无法通过部署方式解决。

## 本地运行

要求：**Node.js >= 20**（项目为 ESM，`package.json` 中 `"type": "module"`）。

```bash
# 进入项目目录
cd music-downloader

# 无需 npm install（零依赖），直接启动
node server.js

# 或使用 npm 脚本
npm start
```

启动后访问 <http://localhost:3000>。默认监听 `0.0.0.0:3000`，默认曲库目录为项目下的 `./downloads`（即 `path.resolve(__dirname, 'downloads')`，启动时自动创建）。

修改端口、上游接口或曲库目录：

```bash
PORT=8080 UPSTREAM_API=https://example.com/api/ node server.js

# 将曲库保存到自定义路径（需当前用户对该目录有读写权限）
DOWNLOADS_DIR=/your/path node server.js
```

## Docker 构建与运行

### 使用 docker build / docker run

镜像基于 `node:22-alpine`，预置环境变量 `DOWNLOADS_DIR=/data/downloads`，并声明 `VOLUME ["/data/downloads"]`。请务必挂载宿主机目录，否则容器重建后曲库会丢失。

```bash
# 构建镜像
docker build -t music-downloader:latest .

# 创建宿主机曲库目录（确保容器内 node 用户 uid 1000 可写，见常见问题）
mkdir -p ./downloads
sudo chown -R 1000:1000 ./downloads

# 运行容器，将宿主机 ./downloads 挂载到容器 /data/downloads
docker run -d \
  --name music-downloader \
  -p 3000:3000 \
  -e PORT=3000 \
  -e UPSTREAM_API=https://blog.ilingku.com/tool/163music/api/ \
  -e DOWNLOADS_DIR=/data/downloads \
  -v "$(pwd)/downloads:/data/downloads" \
  --restart unless-stopped \
  music-downloader:latest

# 查看日志
docker logs -f music-downloader
```

容器以非 root 用户 `node` 运行，并内置健康检查（`wget -q -O /dev/null http://127.0.0.1:3000/api/health`）。

### 使用 docker compose

`docker-compose.yml` 已配置 `DOWNLOADS_DIR=/data/downloads` 及卷映射 `${MUSIC_HOST_DIR:-./downloads}:/data/downloads`：默认使用项目下的 `./downloads` 作为宿主机曲库目录，也可以通过 `.env` 中的 `MUSIC_HOST_DIR` 指定其他路径。

```bash
# 准备宿主机曲库目录（确保容器内 node 用户 uid 1000 可写）
mkdir -p ./downloads
sudo chown -R 1000:1000 ./downloads

# 构建并后台启动
docker compose up -d --build

# 查看状态与日志
docker compose ps
docker compose logs -f

# 停止并移除容器
docker compose down
```

如需自定义上游接口，可在执行时通过环境变量覆盖，或新建 `.env` 文件（与 `docker-compose.yml` 同目录）：

```bash
# 方式一：命令行覆盖
UPSTREAM_API=https://your.api.example/ docker compose up -d --build

# 方式二：.env 文件
echo 'UPSTREAM_API=https://your.api.example/' > .env
docker compose up -d --build
```

## 获取代码与快速部署

项目仓库：<https://github.com/gametop0001/music-downloader>

### 方式一：git clone（推荐）

要求：已安装 Docker 与 Docker Compose 插件。

```bash
git clone https://github.com/gametop0001/music-downloader.git
cd music-downloader

# 准备宿主机曲库目录（确保容器内 node 用户 uid 1000 可写）
mkdir -p ./downloads
sudo chown -R 1000:1000 ./downloads

# 构建并后台启动
docker compose up -d --build

# 查看状态与验证
docker compose ps
curl http://127.0.0.1:3000/api/health
# 预期返回：{"status":"ok",...}
```

启动后浏览器访问 <http://localhost:3000>。

### 方式二：下载源码压缩包

不使用 Git 时，可直接下载 `main` 分支压缩包：

```bash
curl -L -o music-downloader.tar.gz \
  https://github.com/gametop0001/music-downloader/archive/refs/heads/main.tar.gz
tar -xzf music-downloader.tar.gz
cd music-downloader-main

mkdir -p ./downloads
sudo chown -R 1000:1000 ./downloads

docker compose up -d --build
docker compose ps
curl http://127.0.0.1:3000/api/health
```

也可以在 GitHub 页面点击 `Code → Download ZIP` 下载后解压，执行相同步骤。

> 源码仓库与压缩包不包含任何曲库数据（`downloads/`、`data/`、`.env` 等均被忽略），不会把歌曲文件带入仓库或镜像。

### 部署到其他服务器 / 自定义路径与端口

1. **修改下载路径**：`docker-compose.yml` 默认将宿主机 `./downloads` 挂载到容器 `/data/downloads`。可通过以下任意方式修改：

   - **方式 A（推荐）**：复制示例环境变量并设置宿主机路径：

     ```bash
     cp .env.example .env
     echo 'MUSIC_HOST_DIR=/srv/music' >> .env
     mkdir -p /srv/music
     sudo chown -R 1000:1000 /srv/music
     docker compose up -d --build
     ```

   - **方式 B**：直接修改 `docker-compose.yml` 的 `volumes`：

     ```yaml
     volumes:
       - /srv/music:/data/downloads
     ```

   无论哪种方式，请确保宿主机目录存在且容器内 `node` 用户（uid 1000）可写。

2. **修改访问端口**：调整 `docker-compose.yml` 的端口映射，例如：

   ```yaml
   ports:
     - "8080:3000"
   ```

3. **修改上游接口**：通过 `.env` 或命令行覆盖 `UPSTREAM_API`：

   ```bash
   # 方式一：命令行覆盖
   UPSTREAM_API=https://your.api.example/ docker compose up -d --build

   # 方式二：写入 .env
   echo 'UPSTREAM_API=https://your.api.example/' >> .env
   docker compose up -d --build
   ```

4. **升级 / 重新部署**：拉取最新代码或替换压缩包后，重新执行 `docker compose up -d --build`；曲库保存在宿主机挂载目录中，不会因重建容器丢失。

5. **停止服务**：

   ```bash
   docker compose down
   ```

### 不使用 Compose：docker build / docker run

解压或 clone 后也可以手动构建并运行：

```bash
docker build -t music-downloader:1.0.0 .
mkdir -p /your/music/path
sudo chown -R 1000:1000 /your/music/path

docker run -d \
  --name music-downloader \
  -p 3000:3000 \
  -e PORT=3000 \
  -e DOWNLOADS_DIR=/data/downloads \
  -e UPSTREAM_API=https://blog.ilingku.com/tool/163music/api/ \
  -v /your/music/path:/data/downloads \
  --restart unless-stopped \
  music-downloader:1.0.0
```

> 提示：镜像内已内置 `DOWNLOADS_DIR=/data/downloads` 与健康检查；宿主机目录权限问题、VIP 解析失败等见下文「常见问题」。

## 环境变量

| 变量名 | 必填 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `PORT` | 否 | `3000` | 服务监听端口。非法值会回退为 `3000`。 |
| `UPSTREAM_API` | 否 | `https://blog.ilingku.com/tool/163music/api/` | 上游第三方接口的基础地址，末尾会自动补齐 `/`。非法地址会回退为默认值。 |
| `DOWNLOADS_DIR` | 否 | 本地：`./downloads`；镜像内：`/data/downloads` | 服务端本地曲库保存根目录。启动时自动递归创建；为空或未设置时使用默认值。 |
| `MUSIC_HOST_DIR` | 否 | `./downloads` | 仅 `docker compose` 使用：宿主机曲库目录，映射到容器内 `/data/downloads`。可在 `.env` 中设置，例如 `/srv/music`。 |
| `NODE_ENV` | 否 | `production`（镜像内） | 运行环境标识。 |

### 修改下载路径

- **本地运行**：

  ```bash
  DOWNLOADS_DIR=/your/path node server.js
  ```

- **Docker（`docker run`）**：把宿主机任意目录挂载到容器内的 `/data/downloads`：

  ```bash
  mkdir -p /your/music/path
  sudo chown -R 1000:1000 /your/music/path
  docker run -d --name music-downloader -p 3000:3000 \
    -e DOWNLOADS_DIR=/data/downloads \
    -v /your/music/path:/data/downloads \
    music-downloader:latest
  ```

- **Docker Compose（推荐）**：在项目目录的 `.env` 中设置 `MUSIC_HOST_DIR`（参考 `.env.example`），或修改 `docker-compose.yml` 中的 `volumes`：

  ```bash
  echo 'MUSIC_HOST_DIR=/srv/music' >> .env
  mkdir -p /srv/music
  sudo chown -R 1000:1000 /srv/music
  docker compose up -d --build
  ```

  ```yaml
  volumes:
    - /srv/music:/data/downloads
  ```

  若坚持使用容器内其他路径，则需同时设置 `DOWNLOADS_DIR` 环境变量为该路径并确保该路径已挂载且 `node` 用户可写。

## 页面使用说明

1. **搜索**：在搜索框输入歌曲名、歌手或专辑关键词并提交，页面展示搜索结果列表；支持翻页浏览。选择音质档位后再解析或下载。
2. **单曲解析**：输入网易云歌曲 ID（或歌曲链接），解析后可查看歌曲名称、歌手、专辑、时长、封面与歌词。
3. **歌单解析**：输入网易云歌单 ID（或歌单链接），解析后展示歌单名称、封面、创建者、简介与曲目列表，可逐首解析 / 下载。
4. **我的曲库**：展示服务端已下载的歌曲列表（按下载时间倒序），可在线播放、查看歌词 / 封面、删除歌曲。
5. **播放器**：点击“下载”后歌曲保存到**服务器磁盘**（浏览器不会直接落盘），可在“我的曲库”中播放；播放器通过 `/api/library/audio/:id` 流式播放，支持拖动进度（HTTP Range）。
6. **音质档位**：以下档位取决于上游接口与歌曲版权，普通歌曲可能自动降级或无法获取：

| 档位值（level） | 前端显示 |
| --- | --- |
| `standard` | 标准音质 |
| `higher` | 较高音质 |
| `exhigh` | 极高音质 |
| `lossless` | 无损音质 |
| `hires` | Hi-Res 音质 |
| `sky` | 沉浸环绕声 |
| `jyeffect` | 高清环绕声 |
| `jymaster` | 超清母带 |

> 原 `/api/download/*` 路由仍然保留（用于浏览器直接导出文件），但前端已不再使用，正常使用请走服务端曲库下载。

## 后端 API

JSON 接口统一返回结构：成功为 `{ "status": "success", "code": 200, "data": ... }`；失败为 `{ "status": "error", "code": <HTTP 状态码>, "message": "中文错误说明" }`。文件类接口返回对应文件流。

### 原有接口（保留）

| 方法 | 路径 | 参数 | 说明 |
| --- | --- | --- | --- |
| GET | `/api/health` | 无 | 健康检查，返回 `{ status: "ok", code: 200, time, uptime }`。 |
| GET | `/api/search` | `keyword`（必填，≤100 字符）、`page`（默认 1）、`size`（默认 20，范围 1–50）、`level` | 搜索歌曲，返回 `data.songs` 与 `data.total`。 |
| GET | `/api/song` | `id`（必填，纯数字歌曲 ID）、`level` | 解析单曲，`data` 含 `id,name,artists,album,picUrl,duration,audioUrl,size,level,lyric` 等。 |
| GET | `/api/playlist` | `id`（必填，纯数字歌单 ID）、`level` | 解析歌单，`data` 含 `id,name,coverImgUrl,creator,trackCount,description,tracks`。 |
| GET | `/api/download/audio` | `id`（必填）、`level` | 浏览器导出：服务端代理下载音频（`Content-Disposition: attachment`）。 |
| GET | `/api/download/lyric` | `id`（必填） | 浏览器导出：LRC 歌词（`text/plain; charset=utf-8`）。 |
| GET | `/api/download/cover` | `id`（必填） | 浏览器导出：封面图片。 |

所有 `level` 参数默认 `standard`，非法值会回退为 `standard`（`/api/library/download` 中非法 `level` 则返回 400）。

### 新增服务端曲库接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/api/library/download` | 创建下载任务。请求体 JSON：`{ "id": "186016", "level": "standard", "withLyric": true, "withCover": true }`。`id` 必须为纯数字；`level` 白名单，默认 `standard`；`withLyric` / `withCover` 可选布尔值。立即返回 `202`：`{ status: "success", code: 202, data: { taskId, songId } }`。 |
| GET | `/api/tasks/:taskId` | 查询任务状态。返回 `data`：`{ taskId, songId, state: "pending"\|"running"\|"done"\|"error", message, name?, error?, createdAt, updatedAt, result? }`。任务不存在返回 404。仅保留最近 100 条任务。 |
| GET | `/api/library` | 列出本地曲库。返回 `data: { items: [...], total }`，每项为 `meta.json` 内容附加 `audioUrl`（`/api/library/audio/<id>`）、`lyricUrl`、`coverUrl`、`folder`；按 `downloadedAt` 倒序。 |
| GET | `/api/library/audio/:id` | 以内联方式流式播放本地音频，`Content-Type` 取自 `meta.audioMime`。支持 HTTP Range：返回 `206 Partial Content` + `Content-Range` + `Accept-Ranges: bytes`；非法 / 越界 Range 返回 `416`。 |
| GET | `/api/library/lyric/:id` | 返回 `text/plain; charset=utf-8` 的内联歌词；歌曲或歌词不存在返回 404。 |
| GET | `/api/library/cover/:id` | 返回 `image/*` 内联封面；歌曲或封面不存在返回 404。 |
| DELETE | `/api/library/:id` | 校验 `id` 为纯数字后删除 `DOWNLOADS_DIR/<id>` 整个目录。**幂等**：歌曲不存在也返回 200（`data.deleted` 为 `false`），`message` 为“歌曲不存在，已幂等忽略”。 |

后台下载流程：调用上游 `songAll` 获取元数据 → 解析 `audioUrl` 的 302 `Location` → 下载最终音频流写入临时文件（`.part`）后重命名为 `audio.<ext>` → 可选下载歌词（UTF-8 存为 `lyric.lrc`）与封面（按 `Content-Type` / 文件魔数确定扩展名与 MIME）→ 写 `meta.json` → 原子替换目标目录 → 任务置为 `done`。任务失败时置为 `error` 并给出中文错误消息，临时文件自动清理。

### 示例 curl

```bash
# 健康检查
curl http://localhost:3000/api/health

# 搜索歌曲（每页 10 条）
curl "http://localhost:3000/api/search?keyword=周杰伦&page=1&size=10&level=standard"

# 解析单曲（歌曲 ID：186016）
curl "http://localhost:3000/api/song?id=186016&level=lossless"

# 解析歌单
curl "http://localhost:3000/api/playlist?id=3778678&level=standard"

# ---- 服务端曲库：下载并轮询任务 ----
# 1) 创建下载任务，返回 taskId
curl -X POST "http://localhost:3000/api/library/download" \
  -H "Content-Type: application/json" \
  -d '{"id":"186016","level":"standard","withLyric":true,"withCover":true}'
# 输出示例：{"status":"success","code":202,"data":{"taskId":"<uuid>","songId":"186016"}}

# 2) 轮询任务状态（将 <taskId> 替换为实际值；可重复执行直到 state 为 done 或 error）
curl "http://localhost:3000/api/tasks/<taskId>"

# 3) 查看本地曲库列表
curl "http://localhost:3000/api/library"

# 4) 在线播放（支持 Range，浏览器/播放器可直接使用该地址）
curl -I "http://localhost:3000/api/library/audio/186016"
curl -H "Range: bytes=0-1023" -o part.bin "http://localhost:3000/api/library/audio/186016"

# 5) 获取歌词与封面
curl "http://localhost:3000/api/library/lyric/186016"
curl -o cover.jpg "http://localhost:3000/api/library/cover/186016"

# 6) 删除曲库中的歌曲（幂等）
curl -X DELETE "http://localhost:3000/api/library/186016"

# ---- 原有浏览器导出接口（保留） ----
curl -L -o song.mp3 "http://localhost:3000/api/download/audio?id=186016&level=exhigh"
curl -L -o lyric.lrc "http://localhost:3000/api/download/lyric?id=186016"
curl -L -o cover.jpg "http://localhost:3000/api/download/cover?id=186016"
```

> 说明：`/api/song` 返回的 `audioUrl` / `lyric` / `picUrl` 为上游带鉴权的临时地址，可能随时过期；曲库下载由服务端重新解析并落盘。前端静态页面由根路径 `/` 提供。

## 常见问题

### 1. 提示 VIP 歌曲无法解析 / 下载任务失败

部分歌曲为 VIP 或版权受限资源，上游接口返回的音频地址 `Location` 为空或无法解析，服务会返回如下错误（任务 `state` 为 `error`，`error` / `message` 字段为该文案）：

```json
{ "status": "error", "code": 502, "message": "该歌曲可能为 VIP 或版权受限，当前接口无法解析（接口可能已过期）" }
```

此类歌曲属于上游资源限制，无法通过本项目绕过。可尝试更换音质档位（例如 `standard`），或确认该歌曲在当前上游接口是否可用。

### 2. 接口过期 / 全部解析失败

上游接口为第三方服务，地址或鉴权策略可能随时变更。若所有请求均失败，优先检查：

- 网络能否正常访问 `UPSTREAM_API`；
- 默认接口是否仍然可用（<https://blog.ilingku.com/tool/163music/>）；
- 如接口地址已变更，通过环境变量 `UPSTREAM_API` 指向新的接口地址（Docker 部署时在 `docker run -e` 或 `docker-compose.yml` / `.env` 中配置）后重启服务。

### 3. 曲库目录权限不足 / 下载失败（EACCES / permission denied）

- 容器内进程以非 root 用户 `node`（uid 1000）运行。挂载宿主机目录时，请确保该目录对容器内 `node` 用户可写：
  ```bash
  mkdir -p ./downloads
  sudo chown -R 1000:1000 ./downloads
  ```
- 若使用宿主机的其他路径挂载（`-v /your/path:/data/downloads`），同样需要保证该路径可写；
- 本地运行时请确保 `DOWNLOADS_DIR` 指向的目录对当前用户可写，或由服务启动时自动创建（父目录需有写权限）；
- 可查看服务日志确认：`docker logs -f music-downloader`，或检查 `DOWNLOADS_DIR` 是否打印为预期路径。

### 4. 播放器无法拖动进度 / Range 播放异常

- `/api/library/audio/:id` 原生支持 `Range` 请求，会返回 `206 Partial Content`、`Content-Range` 与 `Accept-Ranges: bytes`，越界 Range 返回 `416`；
- 若前面有反向代理（Nginx / Caddy 等），请确认代理未缓冲/改写 `Range` 头，且允许传递 `Content-Range`；
- 浏览器对部分容器格式（如某些 `.flac` / `.m4a`）的兼容性有限，可尝试不同音质档位或使用播放器客户端直接访问音频地址。

### 5. 下载速度慢或中断

- 曲库下载由服务端抓取上游音频 CDN，速度取决于上游 CDN 与服务器网络状况，单首通常需要数秒到十几秒；
- 任务队列最多 2 个并发，其余排队（`pending`），高音质（无损 / Hi-Res 等）文件体积较大，耗时更长；
- 若中途网络抖动导致失败，任务会置为 `error` 并清理临时文件，可稍后重试；`docker logs -f music-downloader` 可查看服务端错误输出；
- 服务器到上游网络受限时，可考虑将服务部署在网络更通畅的环境。

### 6. 启动时端口被占用或 PORT 非法

- `PORT` 非法时会自动回退到 `3000`；
- 端口被占用时可通过 `PORT=8080 node server.js` 或修改 Docker 端口映射（如 `-p 8080:3000`）解决。

### 7. `docker build` 失败提示找不到 `public` / 镜像体积异常

- 请确认项目根目录下存在 `public/` 目录（包含前端静态文件），Dockerfile 会将其复制进镜像；
- `.dockerignore` 已排除 `downloads`、`data`、`*.part` 等曲库数据，避免把本地音乐打包进镜像；若自定义了 `DOWNLOADS_DIR` 在项目目录内，请同步将其加入 `.dockerignore`。

### 8. 重启容器后曲库或任务状态丢失

- 曲库文件保存在卷映射的宿主机目录（compose 默认 `./downloads`，或 `.env` 中的 `MUSIC_HOST_DIR`），挂载正确时重启 / 重建容器曲库仍保留；未挂载卷时容器删除会丢失；
- 任务表保存在内存中，服务重启后历史任务状态会清空（最近保留 100 条），这不影响已保存到磁盘的曲库。

## 免责声明

- 本项目**仅供个人学习、技术研究与交流使用**，请勿用于任何商业用途或大规模分发。
- 项目的搜索、解析、下载能力均依赖第三方接口（上游接口来自 <https://blog.ilingku.com/tool/163music/>），本项目不生产、不托管任何音频内容。
- 使用服务端本地曲库功能时，下载的音频、歌词、封面会保存到**您自行提供并管理的服务器磁盘目录**（`DOWNLOADS_DIR`）；是否下载、存储及如何使用由使用者自行决定并负责。
- 音乐、歌词、封面等内容的版权归原作者及相应版权方所有。因使用本项目产生的任何版权纠纷或法律责任由使用者自行承担，请支持正版音乐。
