import assert from "node:assert/strict";
import { test } from "node:test";
import { clientIp } from "../src/client-ip.js";

function req(remoteAddress, forwardedFor) {
  const headers = forwardedFor === undefined ? {} : { "x-forwarded-for": forwardedFor };
  return { socket: { remoteAddress }, headers };
}

test("an untrusted peer is the client, whatever the header says", () => {
  assert.equal(clientIp(req("198.51.100.7", "203.0.113.9")), "198.51.100.7");
  assert.equal(clientIp(req("127.0.0.1", "198.51.100.7")), "127.0.0.1");
});

test("behind a trusted proxy the forwarded address is the client", () => {
  assert.equal(clientIp(req("127.0.0.1", "198.51.100.7"), ["127.0.0.1"]), "198.51.100.7");
});

test("trusted inner hops are skipped", () => {
  const forwarded = req("127.0.0.1", "198.51.100.7, 10.0.0.5");
  assert.equal(clientIp(forwarded, ["127.0.0.1", "10.0.0.5"]), "198.51.100.7");
});

test("IPv4-mapped peers are normalized", () => {
  assert.equal(clientIp(req("::ffff:127.0.0.1", "198.51.100.7"), ["127.0.0.1"]), "198.51.100.7");
});

test("entries that are not addresses are ignored", () => {
  assert.equal(clientIp(req("127.0.0.1", "unknown, 198.51.100.7"), ["127.0.0.1"]), "198.51.100.7");
  assert.equal(clientIp(req("127.0.0.1", "unknown"), ["127.0.0.1"]), "127.0.0.1");
});
