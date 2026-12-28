addEventListener('fetch', event => {
  event.respondWith(handleRequest(event.request))
})

async function handleRequest(request) {
  const url = new URL(request.url)
  const hostname = url.hostname

  // mn.zhy.us.kg 需要走本机页面，而不是 zhy→hanson 整域重定向；
  // 转到另一个 zone 的 mn.hanson 源站，避免同 zone Worker 自循环。
  if (hostname === 'mn.zhy.us.kg') {
    const target = new URL(request.url)
    target.hostname = 'mn.hanson.dpdns.org'
    const headers = new Headers(request.headers)
    headers.delete('host')
    const init = { method: request.method, headers, redirect: 'manual' }
    if (request.method !== 'GET' && request.method !== 'HEAD') init.body = request.body
    return fetch(target.toString(), init)
  }
  
  // 快速检查是否匹配
  const isTargetDomain = hostname === 'zhy.us.kg' || hostname.endsWith('.zhy.us.kg')
  
  if (!isTargetDomain) {
    return fetch(request)
  }
  
  // 快速计算新主机名
  const newHostname = hostname === 'zhy.us.kg'
    ? 'hanson.dpdns.org'
    : hostname.replace('.zhy.us.kg', '.hanson.dpdns.org')
  
  // 构建重定向URL
  return Response.redirect(
    `https://${newHostname}${url.pathname}${url.search}${url.hash}`,
    301
  )
}