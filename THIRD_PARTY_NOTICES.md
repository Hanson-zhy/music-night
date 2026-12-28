# Third-party notices

KuGouMusicApi is not vendored here and is installed separately. The phone module
bundles the curl runtime binaries/shared libraries listed below; their license
texts are in `licenses/`.

## KuGouMusicApi

- Project: <https://github.com/MakcRe/KuGouMusicApi>
- License: MIT
- Copyright: Copyright (c) 2023 MakcRe

Used as a local anonymous playlist metadata API and as a reference for the
KuGou concept/lite `/v5/url` request parameters and signing. The project is not
copied into this repository; the README explains how to clone it into
`playlist-api/`.

```
MIT License

Copyright (c) 2023 MakcRe

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Bundled curl runtime (phone module)

The phone module bundles curl 8.23.0 and these shared libraries for the phone's
signed `/v5/url` request:

| Component | Version | License | License file |
|---|---|---|---|
| curl | 8.23.0 | curl license (MIT-style) | `licenses/curl.txt` |
| OpenSSL | 3.6.5 | Apache-2.0 | `licenses/openssl.txt` |
| nghttp2 | 1.70.0 | MIT | `licenses/libnghttp2.txt` |
| nghttp3 | 1.18.0 | MIT | `licenses/libnghttp3.txt` |
| ngtcp2 | 1.25.0 | MIT | `licenses/libngtcp2.txt` |
| libssh2 | 1.11.1 | BSD-3-Clause | `licenses/libssh2.txt` |
| zlib | 1.3.2 | Zlib | `licenses/zlib.txt` |

No other third-party source code is included in this repository.
