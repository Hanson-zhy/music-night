# 鸣谢与参考

本项目实际参考或使用其**代码/思路**的项目：

| 项目 | 参考 / 使用的功能 |
|---|---|
| [KuGouMusicApi](https://github.com/MakcRe/KuGouMusicApi)（作者 MakcRe；package author: Lines，MIT） | 1. **使用**其匿名的歌单元数据接口：在本地运行 `playlist-api`（`platform=lite`，端口 3123），`server/sync.js` 调用 `/playlist/track/all` 读取分享歌单；底层对应其 `module/playlist_track_all.js` 的 `/pubsongs/v2/get_other_list_file_nofilt`。<br>2. **参考**其酷狗概念版/轻量版 `/v5/url` 请求参数和 `key` / Android `signature` 构造方式、`quality` 取值（128 / 320 / flac）、`album_audio_id` 与 `relate_goods` 的音质映射；手机端 Go 服务按这些接口事实在本机实现签名，最终请求由手机直接发出。 |
| [curl](https://github.com/curl/curl)（curl license） | 手机模块内置的 HTTP 客户端二进制；Go 服务用它执行签名后的 `/v5/url` 请求。其依赖库（OpenSSL、nghttp2/nghttp3/ngtcp2、libssh2、zlib）的许可证见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) 和 `licenses/`。 |

## 说明

- 除 KuGouMusicApi、内置 curl 及其依赖库外，其他运行时、网络、部署平台和托管服务只是被**使用**，不涉及参考其代码或思路，因此不列入鸣谢。
- `KuGouMusicApi` 的完整许可证和版权声明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。本项目没有把它的代码复制进仓库；需要按 README 单独克隆到 `playlist-api/`。
- 点赞/会员/版权等权利属于酷狗及其权利人；本项目只操作**你自己的账号**，不包含任何音乐文件，也不绕过 DRM。
- 手机端读取的 token / mid / dfid 只留在手机上，服务器侧只保存 `authKey`。
