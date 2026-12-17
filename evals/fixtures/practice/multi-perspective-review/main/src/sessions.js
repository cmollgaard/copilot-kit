import { randomBytes } from "node:crypto";

export function createSessionStore({ ttlSeconds, now = Date.now }) {
  const sessions = new Map();

  return {
    create(userId) {
      const id = randomBytes(24).toString("base64url");
      sessions.set(id, { userId, expiresAt: now() + ttlSeconds * 1000 });
      return id;
    },
    get(id) {
      const session = sessions.get(id);
      if (!session) return null;
      if (session.expiresAt <= now()) {
        sessions.delete(id);
        return null;
      }
      return session;
    },
    destroy(id) {
      sessions.delete(id);
    },
  };
}
