# Music Night

> 酷狗概念版歌单镜像：手机本地签名取链、增删改查同步、固定顺序网页播放器。

- 主站：<https://music-night.hanson.dpdns.org/>
- 短域名：<https://mn.zhy.us.kg/>（301 到主站）
- 分享页源：由 `.env` 的 `PLAYLIST_SHARE_URL` 配置（酷狗分享页源链接）

这是一个**个人自托管**项目：服务器每天/手动同步酷狗概念版歌单，用手机上的酷狗概念版账号在本机取链、下载到服务器，再通过一个按歌单顺序播放的网页播放器收听。服务器不保存酷狗账号 token；token、mid、dfid 都在手机上。

> 非官方项目，与酷狗音乐没有任何关联。只使用**你自己的账号**，请遵守酷狗的用户协议和当地法律。仓库不包含任何音乐文件。

## 功能

- **概念版会员取链**：手机端 Go 服务读取酷狗 App 的账号凭据，在手机本地构造签名请求，经手机网络访问 `/v5/url`，只把酷狗返回的 JSON 回传给服务器。
- **歌单同步**：从分享页解析 collection ID，每天自动同步（另加手动按钮）。
  - 增：新歌下载
  - 删：分享页已移除 `mixsongid` 的 state 和本地文件一并删除
  - 改：元数据（歌名/歌手/专辑）变化只更新 state；音频 hash/音质变化才重新下载；顺序变化单独处理
  - 查：每次拉取当前分享页曲目并与 state、本地文件对比
- **顺序**：始终使用酷狗歌单的 `sort` 顺序，写入 `state.order`；网页列表/自动下一首都按这个顺序，不随机。
- **复用**：新旧 `mixsongid` 切换时，只有歌名、歌手一致并且音频 hash 相同才复用旧文件；专辑可以不同。否则重新下载。
- **MP3 与 FLAC 双份**：每首歌额外下载 MP3（优先 320k，回退 128k）；主文件本身是 MP3 时不重复下载。FLAC 保留为高音质。
- **网页播放器**：默认播放 MP3（省流量、弱网更稳）；页面顶部有音质**下拉栏**：`流畅（MP3，HQ）` / `高音质（FLAC，SQ）`。读取 state 顺序，HTTP Range 流式播放，自动下一首，当前播放高亮。
- **手动同步按钮**：按钮置灰 + 旋转加载图标「正在同步中」；无变化提示「歌单完整，无需同步」；有新歌提示「检测到 n 首新歌，正在下载」，缺少 MP3 时提示「检测到 n 首缺少 MP3，正在下载」，并为每首显示进度条。
- **短域名**：`mn.zhy.us.kg` 只做 301 重定向到 `music-night.hanson.dpdns.org`；`mn.hanson` 同样重定向。主站直接由 Cloudflare 代理到 nginx/player。

## 架构

```mermaid
flowchart LR
  B["浏览器<br/>https://music-night.hanson.dpdns.org/"] --> W["Cloudflare 代理"]
  W -->|"源站"| O["nginx :8443<br/>music-night 源站"]
  MN["mn.zhy.us.kg / mn.hanson"] -.->|"301"| B
  O --> P["Node player :8791<br/>/api/playlist /audio"]
  P --> M["/root/Music<br/>.kugou-sync-state.json"]

  S["Node sync<br/>server/sync.js"] -->|"playlist"| A["KuGouMusicApi :3123"]
  S -->|"/resolve"| E["Node egress :8788"]
  E --> PH["手机 Go egress :8790<br/>读概念版凭据 + 本地签名"]
  PH -->|"手机网络 /v5/url"| K["酷狗网关"]
  S -->|"下载并校验 MD5"| CDN["酷狗 CDN"]
  S --> M
  S -.->|"每日 04:30"| T["kugou-sync.timer"]
  W -.->|"Worker：其他 *.zhy 子域"| R["301 到对应 hanson 子域"]
```

- **手机端**：KernelSU/Magisk 模块 + Go HTTP 服务（默认 8790）。读取 `com.kugou.android.lite` 的 App 凭据，在本地签名，经手机网络取链；服务器拿不到 token。
- **服务器端**：`egress.js`（转发到手机）、`sync.js`（歌单 diff + 下载）、`player.js`（顺序播放器）、`playlist-api`（KuGouMusicApi 匿名歌单元数据接口）。
- **网页入口**：`music-night.hanson.dpdns.org` → Cloudflare 代理 → 源站 nginx → Node player；`mn` 只做 301。nginx 负责 TLS/反向代理，audio 开启 Range。

## 环境要求

- 服务器：Linux，Node.js、Go（可选，若自己构建手机二进制）、nginx、systemd。
- 手机：Android + KernelSU/Magisk；安装并登录**酷狗概念版**；模块内含 curl 兜底（`bin/curl` + 依赖库 + CA）；安装时脚本若发现手机已有可用 curl，只会跳过 `system/bin/curl` 覆盖。
- 服务器与手机之间需要能网络互通：同一局域网、Tailscale、其他 VPN/组网或端口转发都可以；**推荐 Tailscale，但不是必需**。
- Cloudflare 账号 + 托管域名（使用短域名时需要）；证书可用 acme.sh / Let's Encrypt。

## 快速开始

### 1. 取代码

```bash
git clone https://github.com/Hanson-zhy/music-night.git /opt/music-night
cd /opt/music-night
```

### 2. 安装歌单元数据 API

同步需要一个本地 `KuGouMusicApi` 服务（MIT，见[鸣谢](#鸣谢)）：

```bash
cd /opt/music-night
git clone https://github.com/MakcRe/KuGouMusicApi.git playlist-api
cd playlist-api
npm install
```

`deploy/systemd/kugou-playlist.service` 使用：

```ini
WorkingDirectory=/opt/music-night/playlist-api
Environment=platform=lite
Environment=PORT=3123
ExecStart=/usr/bin/node app.js
```

### 3. 配置服务器

```bash
cd /opt/music-night
cp .env.example .env
chmod 600 .env
# 编辑 .env：PLAYLIST_SHARE_URL = 酷狗分享页源链接（不是播放器域名）

cp server/config.example.json server/config.json
chmod 600 server/config.json
```

至少修改：

| 字段 | 说明 |
|---|---|
| `authKey` | 服务器 ↔ 手机共享的随机密钥；用 `openssl rand -hex 32` 生成 |
| `listenHost` / `port` | 服务器 egress 监听地址（Tailscale IP、局域网 IP 或其他手机可达地址），默认 8788 |
| `phoneHost` / `phonePort` | 手机 Go 服务地址，默认 8790 |
| `dataDir` | 下载目录，示例 `/root/Music` |
| `playlistShareUrl` | 酷狗分享页**源链接**的兜底值；实际优先读 `.env` 的 `PLAYLIST_SHARE_URL`（不是播放器域名） |
| `playlistId` | 分享页无法解析 ID 时的兜底 collection ID |
| `playlistApiUrl` | KuGouMusicApi 地址，默认 `http://127.0.0.1:3123` |
| `playerPort` | 播放器端口，默认 8791 |

`server/config.json` 不要提交到 Git。

### 4. 手机端

在手机上构建 Go 二进制并准备模块文件：

```bash
cd /opt/music-night/phone
./build.sh
```

把 `phone/module/` 目录整体放到 `/data/adb/modules/kugou-egress/`（至少包含）：

- `module.prop` / `service.sh` / `customize.sh`（安装时自动运行）
- `kugou-egress-server`（Go 构建产物）
- `bin/`、`lib/`、`etc/`（模块内置 curl、依赖库和 CA；始终保留，作为兜底）
- `system/bin/curl`（模块的系统覆盖包装器；仅在没有手机 curl 时安装）
- `egress.conf`（从 `phone/module/egress.conf.example` 复制，写入同一个 `authKey`）

`egress.conf` 权限 `0600`；`service.sh`、`bin/curl`、`system/bin/curl`、`kugou-egress-server` 权限 `0755`。重启手机（先征得机主同意）后检查：

```bash
# 手机上的 Go 服务
curl -s "http://<phone>:8790/health?key=<authKey>"
```

手机端依赖：

- 酷狗概念版已登录，App 的 `shared_prefs` 里有 token/mid/dfid
- 安装时 `customize.sh` 会探测 `/data/adb/ksu/bin/curl`、`/system/bin/curl`：有可用 curl 就**不安装模块的 `system/bin/curl`**（脚本删除该文件）并写 `curl.env`；模块自己的 `bin/`、`lib/`、`etc/` 保留。没有手机 curl 时才安装 `system/bin/curl`。`service.sh` 读取 `curl.env`，把 `KUGOU_CURL` 传给 Go 服务
- 服务器与手机网络互通（推荐 Tailscale，也支持局域网、其他 VPN/组网或端口转发）

### 5. 启动服务器服务

```bash
sudo cp deploy/systemd/*.service deploy/systemd/*.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now kugou-egress kugou-playlist kugou-player
sudo systemctl enable --now kugou-sync.timer
```

手动同步一次：

```bash
sudo systemctl start kugou-sync.service
```

### 6. 网页入口（可选短域名）

- `deploy/nginx/music-night.conf.example`：8443 源站反代到 `127.0.0.1:8791`（本机 443 若被 nginx stream 的 SNI 路由占用，HTTPS server 实际监听 8443）。
- `deploy/cloudflare/worker.js`：`mn.zhy.us.kg` 301 到主站；其他 zhy 子域继续 301 到对应 hanson 子域。请把其中的域名改成你自己的。
- 证书和 DNS 参考部署记录；`music-night.hanson` 需要 A 记录指向源站并由 Cloudflare 代理；`mn` 的 DNS 保留，Worker 需要配置 `*.zhy.us.kg/*` 与 `zhy.us.kg/*` 路由。

## 同步语义

- `hash` = 音频文件的 MD5；不同音质/版本有不同 hash。
- `mixsongid` = 歌曲版本 ID（请求 `/v5/url` 时用作 `album_audio_id`）；不同版本/不同歌手版本通常是不同 `mixsongid`。
- 歌单的 `relate_goods[]` 提供同一版本的多个音质档（bitrate/level/size/hash），服务器优先尝试较高档；概念版账号请求高解析时可能实际返回 FLAC。
- **顺序**：每次同步按歌单 `sort` 更新 `state.order` 和 `playlistOrder`；只改顺序不重新下载。
- **元数据**：歌名/歌手/专辑变化且 hash 未变时，只更新 state。
- **音频**：`topHash`/选定音质 hash 变化、文件缺失时重新下载。每首歌还会补齐 MP3；MP3 缺失也算未完成，会显示“缺少 MP3 / MP3 补齐”。
- **删除**：分享页没有的 `mixsongid` 会从 state 和 `/root/Music` 删除文件。
- **复用**：旧 `mixsongid` 从分享消失、新 `mixsongid` 出现时，若歌名和歌手一致、旧主文件 hash 在新曲目的 `relate_goods` 中且 MD5 校验通过，则移动旧文件复用，不重新下载；专辑允许不同。只有标题或歌手不同时即使 hash 相同也不复用。MP3 目前不参与复用，会按当前曲目重新下载。
- 状态文件：`/root/Music/.kugou-sync-state.json`；进度文件：`/root/Music/.kugou-sync-progress.json`。
- 播放器按 `state` 里的 `mp3` 记录匹配格式；若没有该记录，会按同名文件在同目录或 `MP3/` 子目录查找（匹配算法，兼容手动整理）。

## 已知限制

- 目前主文件复用只覆盖“旧版本从分享消失、被新版本替换”的情况；如果新旧两个版本同时留在歌单里，新版本仍会按新增下载。MP3 复用未实现。
- 酷狗概念版 App 掉登录后需要重新登录；当前没有自动重登流程。
- 安装时 `customize.sh` 决定是否安装模块的 `system/bin/curl`：手机已有可用 curl 时，只删除这个覆盖文件，模块内的 `bin/`、`lib/`、`etc/` 仍保留；没有手机 curl 时才保留 `system/bin/curl`。`curl.env` 记录最终使用的 curl，`service.sh` 读取后交给 Go 服务。
- 概念版高解析请求可能被酷狗降级到 FLAC；同步会记录实际返回的 hash/音质。
- 同步按钮和网页是公开的；如果暴露公网，请自行加访问控制（Cloudflare Access、Basic Auth 等）。
- 酷狗接口是非官方、会变化的；本项目只依赖你自己账号的访问权限，不绕过 DRM。

## 鸣谢

参考和使用的项目、以及参考或使用的功能，详见 [ACKNOWLEDGEMENTS.md](ACKNOWLEDGEMENTS.md)：

- **KuGouMusicApi**（MakcRe）—— 本地匿名歌单元数据 API；并参考了概念版/轻量版 `/v5/url` 请求参数、`key`/`android signature` 构造、音质映射等。
- **curl**（内置到手机模块）—— HTTP 客户端二进制；Go 服务用它执行签名后的 `/v5/url` 请求。

除 KuGouMusicApi 和内置 curl（及其依赖库）外，其他运行时、网络、部署平台和托管服务只是**使用**，不涉及参考其代码或思路，因此不列入鸣谢。第三方许可证和版权声明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

## 许可证

本项目使用 [MIT License](LICENSE)。第三方项目保留各自的许可证和版权。
