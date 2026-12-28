# 鸣谢与参考

本文只记录本项目**实际参考或使用**的项目，以及参考/使用的具体功能。

## 参考与使用（项目 + 功能）

| 项目 | 参考 / 使用的功能 |
|---|---|
| [KuGouMusicApi](https://github.com/MakcRe/KuGouMusicApi)（作者 MakcRe；package author: Lines，MIT） | 1. **使用**其匿名的歌单元数据接口：在本地运行 `playlist-api`（`platform=lite`，端口 3123），`server/sync.js` 调用 `/playlist/track/all` 读取分享歌单；底层对应其 `module/playlist_track_all.js` 的 `/pubsongs/v2/get_other_list_file_nofilt`。<br>2. **参考**其酷狗概念版/轻量版 `/v5/url` 请求参数和 `key` / Android `signature` 构造方式、`quality` 取值（128 / 320 / flac）、`album_audio_id` 与 `relate_goods` 的音质映射；手机端 Go 服务按这些接口事实在本机实现签名，最终请求由手机直接发出。 |
| [Termux](https://github.com/termux/termux-app)（GPL-3.0） | 手机模块当前通过 `/data/adb/ksu/bin/curl` 包装器调用 Termux 的 `curl` 来完成 HTTP 请求；仓库不包含 Termux 的代码。 |
| [Cloudflare Workers](https://workers.cloudflare.com/) | `mn` 短域名的请求路由与例外代理：Worker 在 `deploy/cloudflare/worker.js` 中把 `mn` 请求 fetch 到源站，其他同域子域继续跳转。 |
| [Tailscale](https://tailscale.com/) | 手机与服务器之间的私有网络（egress 只通过私网 IP 互通）。 |
| [KernelSU](https://github.com/tiann/KernelSU) / [Magisk](https://github.com/topjohnwu/Magisk) | 手机端的模块运行时（`kugou-egress` 模块）。 |
| [nginx](https://nginx.org/) | 源站 HTTPS 反向代理、SNI/stream 与 Range 转发。 |
| [Node.js](https://nodejs.org/) | 服务器 `egress` / `sync` / `player`、以及本地 `playlist-api` 的运行时。 |
| [Go](https://go.dev/) | 手机端 `kugou-egress-server` 的编译语言与运行时。 |
| [systemd](https://systemd.io/) | 服务器端服务与每日同步定时器。 |
| [acme.sh](https://github.com/acmesh-official/acme.sh) / [Let's Encrypt](https://letsencrypt.org/) | 源站 HTTPS 证书签发与续期。 |

## 说明

- `KuGouMusicApi` 的完整许可证和版权声明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。本项目没有把它的代码复制进仓库；需要按 README 单独克隆到 `playlist-api/`。
- 点赞/会员/版权等权利属于酷狗及其权利人；本项目只操作**你自己的账号**，不包含任何音乐文件，也不绕过 DRM。
- 手机端读取的 token / mid / dfid 只留在手机上，服务器侧只保存 `authKey`。
