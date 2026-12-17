import { isIP } from "node:net";

function normalize(address) {
  const value = String(address ?? "").trim();
  return value.startsWith("::ffff:") && isIP(value.slice(7)) === 4 ? value.slice(7) : value;
}

// Address of the client that sent the request. Behind a trusted proxy, walk
// X-Forwarded-For from the right and skip trusted hops.
export function clientIp(req, trustedProxies = []) {
  const trusted = new Set(trustedProxies.map(normalize));
  const peer = normalize(req.socket?.remoteAddress);
  if (!trusted.has(peer)) return peer;

  const header = req.headers["x-forwarded-for"];
  const hops = String(Array.isArray(header) ? header.join(",") : (header ?? ""))
    .split(",")
    .map(normalize)
    .filter((hop) => isIP(hop) !== 0);

  for (let i = hops.length - 1; i >= 0; i--) {
    if (!trusted.has(hops[i])) return hops[i];
  }
  return hops[0] ?? peer;
}
