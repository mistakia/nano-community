import http from 'http'
import https from 'https'

// nanodb sits two ~235 ms round trips away over the WireGuard overlay, so a
// fresh connection costs a whole round trip before the request. Idle sockets
// stay open for 60 s, shorter than nanodb's 65 s server keepAliveTimeout, so
// this side always closes an idle socket first.
export const NANODB_SOCKET_IDLE_MILLISECONDS = 60000

const agent_options = {
  keepAlive: true,
  timeout: NANODB_SOCKET_IDLE_MILLISECONDS
}
const http_agent = new http.Agent(agent_options)
const https_agent = new https.Agent(agent_options)

// node-fetch agent option: picks the agent matching the nanodb URL's protocol.
export const nanodb_keep_alive_agent = (parsed_url) =>
  parsed_url.protocol === 'https:' ? https_agent : http_agent
