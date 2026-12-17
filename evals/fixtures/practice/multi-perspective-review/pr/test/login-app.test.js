import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { createApp } from "../src/app.js";
import { createUserStore, hashPassword } from "../src/users.js";

const users = createUserStore([
  { id: "u-1", email: "ada@example.test", passwordHash: hashPassword("correct horse") },
]);

function configWith(loginThrottle = {}) {
  return {
    sessionTtlSeconds: 60,
    cookie: { name: "acme_session", secure: false, sameSite: "Lax" },
    loginThrottle: { enabled: true, maxFailures: 5, windowSeconds: 900, trustedProxies: [], ...loginThrottle },
  };
}

async function start(config) {
  const server = createServer(createApp({ config, users }));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    async login(email, password, headers = {}) {
      const res = await fetch(base + "/login", {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify({ email, password }),
      });
      return { status: res.status, retryAfter: res.headers.get("retry-after"), body: await res.json() };
    },
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

test("the sixth failure in the window gets 429 with Retry-After", async () => {
  const app = await start(configWith());
  try {
    for (let i = 0; i < 5; i++) {
      assert.equal((await app.login("ada@example.test", `guess-${i}`)).status, 401);
    }
    const blocked = await app.login("ada@example.test", "guess-5");
    assert.equal(blocked.status, 429);
    assert.deepEqual(blocked.body, { error: "too_many_attempts" });
    assert.ok(Number(blocked.retryAfter) > 0 && Number(blocked.retryAfter) <= 900);
  } finally {
    await app.close();
  }
});

test("a blocked client is refused even with the right password", async () => {
  const app = await start(configWith());
  try {
    for (let i = 0; i < 5; i++) await app.login("ada@example.test", "nope");
    assert.equal((await app.login("ada@example.test", "correct horse")).status, 429);
  } finally {
    await app.close();
  }
});

test("failures for unknown emails count too", async () => {
  const app = await start(configWith());
  try {
    for (let i = 0; i < 5; i++) {
      assert.equal((await app.login(`nobody-${i}@example.test`, "nope")).status, 401);
    }
    assert.equal((await app.login("ada@example.test", "correct horse")).status, 429);
  } finally {
    await app.close();
  }
});

test("clients behind the proxy are counted separately", async () => {
  const app = await start(configWith({ trustedProxies: ["127.0.0.1"] }));
  const from = (ip) => ({ "x-forwarded-for": ip });
  try {
    for (let i = 0; i < 5; i++) await app.login("ada@example.test", "nope", from("198.51.100.7"));
    assert.equal((await app.login("ada@example.test", "nope", from("198.51.100.7"))).status, 429);
    assert.equal((await app.login("ada@example.test", "correct horse", from("198.51.100.8"))).status, 200);
  } finally {
    await app.close();
  }
});

test("throttling can be switched off", async () => {
  const app = await start(configWith({ enabled: false }));
  try {
    for (let i = 0; i < 7; i++) {
      assert.equal((await app.login("ada@example.test", "nope")).status, 401);
    }
  } finally {
    await app.close();
  }
});
