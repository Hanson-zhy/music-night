addEventListener('fetch', event => {
  event.respondWith(handleRequest(event.request))
})

async function handleRequest(request) {
  const url = new URL(request.url)
  const hostname = url.hostname

  // 短域名 mn.zhy.us.kg 只做重定向，主站是 music-night.hanson.dpdns.org。
  if (hostname === 'mn.zhy.us.kg') {
    return Response.redirect(
      `https://music-night.hanson.dpdns.org${url.pathname}${url.search}${url.hash}`,
      301
    )
  }

  // 其他 zhy 域名仍然按原规则跳到对应 hanson 子域。
  const isTargetDomain = hostname === 'zhy.us.kg' || hostname.endsWith('.zhy.us.kg')
  if (!isTargetDomain) {
    return fetch(request)
  }

  const newHostname = hostname === 'zhy.us.kg'
    ? 'hanson.dpdns.org'
    : hostname.replace('.zhy.us.kg', '.hanson.dpdns.org')

  return Response.redirect(
    `https://${newHostname}${url.pathname}${url.search}${url.hash}`,
    301
  )
}
