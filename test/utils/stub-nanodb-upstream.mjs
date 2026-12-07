import http from 'http'
import zlib from 'zlib'

export const sleep = (milliseconds) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds))

// A stand-in for nanodb: each path answers with its configured status, JSON
// body, delay and body delay, gzipped when the client asks, and counts its
// reads and its accepted connections.
export const start_stub_nanodb_upstream = async () => {
  const routes = new Map()
  const calls = new Map()
  const server = http.createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://stub')
    calls.set(req.url, (calls.get(req.url) || 0) + 1)
    const route = routes.get(pathname) || { status: 404, body: { error: 'x' } }
    if (route.delay_milliseconds) await sleep(route.delay_milliseconds)
    const json = Buffer.from(JSON.stringify(route.body))
    res.statusCode = route.status
    res.setHeader('Content-Type', route.content_type || 'application/json')
    let body = json
    if (route.gzip !== false && /gzip/.test(req.headers['accept-encoding'])) {
      res.setHeader('Content-Encoding', 'gzip')
      body = zlib.gzipSync(json)
    }
    // A slow link: headers at once, the body later.
    if (route.body_delay_milliseconds) {
      res.flushHeaders()
      await sleep(route.body_delay_milliseconds)
    }
    if (!res.destroyed) res.end(body)
  })
  // nanodb's own idle keep-alive window.
  server.keepAliveTimeout = 65000
  let connections = 0
  server.on('connection', () => {
    connections += 1
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    base_url: `http://127.0.0.1:${server.address().port}`,
    set: (path, route) => routes.set(path, route),
    calls: (url) => calls.get(url) || 0,
    connections: () => connections,
    reset: () => {
      routes.clear()
      calls.clear()
    },
    close: () => new Promise((resolve) => server.close(resolve))
  }
}
