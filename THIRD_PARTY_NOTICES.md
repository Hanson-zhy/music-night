# Third-party notices

This repository does not vendor the source code of the projects listed below.
They are fetched/installed separately. Their own licenses remain in effect.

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

## Termux

- Project: <https://github.com/termux/termux-app>
- License: GPL-3.0
- Used at runtime through the `curl` binary; no Termux source is included here.

## KernelSU / Magisk

- KernelSU: <https://github.com/tiann/KernelSU> (GPL-3.0)
- Magisk: <https://github.com/topjohnwu/Magisk> (GPL-3.0)
- Used as the Android module runtime; no source is included here.

## acme.sh / Let's Encrypt

- acme.sh: <https://github.com/acmesh-official/acme.sh> (GPL-3.0)
- Let's Encrypt: <https://letsencrypt.org/>
- Used for TLS certificate issuance/renewal; no source is included here.

## nginx, Node.js, Go, systemd

- nginx: <https://nginx.org/> (BSD-2-Clause)
- Node.js: <https://nodejs.org/> (MIT)
- Go: <https://go.dev/> (BSD-3-Clause)
- systemd: <https://systemd.io/> (LGPL-2.1-or-later)
- Used as runtime/deployment tools; no source is included here.

## Cloudflare / Tailscale

- Cloudflare Workers: <https://workers.cloudflare.com/> — platform used for the
  short-domain routing; the Worker script in this repository is our own code.
- Tailscale: <https://tailscale.com/> — private networking between the phone
  and the server.
