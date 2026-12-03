// node serves on loopback behind a Cloudflare Tunnel without trust proxy, so
// req.ip is the tunnel's loopback address; the visitor is the IP Cloudflare
// forwards.
export default function visitor_address(req) {
  return req.headers['cf-connecting-ip'] || req.ip
}
