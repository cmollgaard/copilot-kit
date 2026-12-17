import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

const KEY_LENGTH = 32;
const SCRYPT_OPTIONS = { N: 16384, r: 8, p: 1 };

export function hashPassword(password, salt = randomBytes(16)) {
  const hash = scryptSync(password, salt, KEY_LENGTH, SCRYPT_OPTIONS);
  return `scrypt$${salt.toString("base64")}$${hash.toString("base64")}`;
}

export function verifyPassword(password, encoded) {
  const [scheme, salt, hash] = String(encoded).split("$");
  if (scheme !== "scrypt" || !salt || !hash) return false;
  const expected = Buffer.from(hash, "base64");
  const actual = scryptSync(password, Buffer.from(salt, "base64"), expected.length, SCRYPT_OPTIONS);
  return timingSafeEqual(actual, expected);
}

// Unknown emails are checked against this hash so both paths cost one scrypt call.
const DUMMY_HASH = hashPassword("not-a-real-password", Buffer.alloc(16));

export function createUserStore(records = []) {
  const byEmail = new Map(records.map((record) => [record.email.toLowerCase(), record]));

  function find(email) {
    return byEmail.get(String(email).toLowerCase()) ?? null;
  }

  return {
    find,
    authenticate(email, password) {
      const user = find(email);
      const ok = verifyPassword(password, user ? user.passwordHash : DUMMY_HASH);
      return ok && user && !user.disabled ? user : null;
    },
    size() {
      return byEmail.size;
    },
  };
}
