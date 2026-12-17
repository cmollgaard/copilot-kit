import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, before, test } from "node:test";
import { createApp } from "../src/app.js";
import { hashPassword, createUserStore } from "../src/users.js";

const config = {
  sessionTtlSeconds: 60,
  cookie: { name: "acme_session", secure: false, sameSite: "Lax" },
};

const users = createUserStore([
  { id: "u-1", email: "ada@example.test", passwordHash: hashPassword("correct horse") },
  { id: "u-2", email: "old@example.test", passwordHash: hashPassword("battery staple"), disabled: true },
]);

let server;
let base;

before(async () => {
  server = createServer(createApp({ config, users }));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

function post(path, body, headers = {}) {
  return fetch(base + path, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

test("healthz answers", async () => {
  const res = await fetch(base + "/healthz");
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
});

test("login with the right password sets a session cookie", async () => {
  const res = await post("/login", { email: "ada@example.test", password: "correct horse" });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("set-cookie"), /^acme_session=/);
});

test("wrong password and unknown email look the same", async () => {
  const wrong = await post("/login", { email: "ada@example.test", password: "nope" });
  const unknown = await post("/login", { email: "nobody@example.test", password: "nope" });
  assert.equal(wrong.status, 401);
  assert.equal(unknown.status, 401);
  assert.deepEqual(await wrong.json(), await unknown.json());
});

test("disabled accounts cannot sign in", async () => {
  const res = await post("/login", { email: "old@example.test", password: "battery staple" });
  assert.equal(res.status, 401);
});

test("missing fields are a bad request", async () => {
  const res = await post("/login", { email: "ada@example.test" });
  assert.equal(res.status, 400);
});

test("/me follows the session cookie", async () => {
  const login = await post("/login", { email: "ada@example.test", password: "correct horse" });
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const me = await fetch(base + "/me", { headers: { cookie } });
  assert.equal(me.status, 200);
  assert.deepEqual(await me.json(), { userId: "u-1" });

  await post("/logout", {}, { cookie });
  const signedOut = await fetch(base + "/me", { headers: { cookie } });
  assert.equal(signedOut.status, 401);
});
