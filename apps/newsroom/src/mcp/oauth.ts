import { randomBytes, randomUUID } from "node:crypto";
import OAuth2Server from "@node-oauth/oauth2-server";
import { and, eq, gt, isNull, lt } from "drizzle-orm";
import type { Payload } from "payload";
import { newsroomUser } from "../access/user";
import { digest, clientScopes, flagsFor, normalizedScopes, scopesFor, secretMatches, type McpConfig, type ScopeFlags } from "./config";
import { mcpCodes, mcpDb, mcpGrants } from "./db";

const ACCESS_SECONDS = 15 * 60;
const GRANT_SECONDS = 30 * 24 * 60 * 60;
const token = async () => randomBytes(32).toString("base64url");

/** System lookup is limited to resolving an authenticated account. No newsroom
 * content can be read here. Every tool gets a fresh request as this user. */
export async function activeAccount(payload: Payload, id: number) {
  const result = await payload.find({ collection: "users", where: { id: { equals: id }, enabled: { equals: true } }, limit: 1, depth: 0, overrideAccess: true });
  const account = result.docs[0];
  return account && newsroomUser(account) ? { ...account, collection: "users" as const } : null;
}

/** Use the same client-scope policy for OAuth and asynchronous event delivery. */
export function grantScopesAllowed(config: McpConfig | null, id: string, flags: ScopeFlags) {
  const entry = config?.clients.find((candidate) => candidate.id === id);
  return !!entry && scopesFor(flags.writeEnabled, flags).every((scope) => clientScopes(entry).includes(scope));
}

type Model = OAuth2Server.AuthorizationCodeModel & OAuth2Server.RefreshTokenModel;

export function oauthServer(payload: Payload, config: McpConfig, mode: "authorize" | "token") {
  const db = mcpDb(payload);
  const client = (id: string): OAuth2Server.Client | null => {
    const registered = config.clients.find((candidate) => candidate.id === id);
    return registered ? { id, redirectUris: registered.redirectUris, grants: ["authorization_code", "refresh_token"] } : null;
  };
  const validGrant = (id: string, flags: ScopeFlags) => grantScopesAllowed(config, id, flags);
  const model: Model = {
    generateAuthorizationCode: token,
    generateAccessToken: token,
    generateRefreshToken: token,
    async getClient(id, secret) {
      const registered = config.clients.find((candidate) => candidate.id === id);
      if (!registered) return null;
      if (mode === "token" && registered.secret && (!secret || !secretMatches(secret, registered.secret))) return null;
      if (mode === "token" && !registered.secret && secret) return null;
      return client(id);
    },
    async validateScope(_user, registered, scope) {
      const normalized = normalizedScopes(scope?.join(" "));
      return normalized && validGrant(registered.id, flagsFor(normalized.split(" "))) ? normalized.split(" ") : false;
    },
    async validateRedirectUri(uri, registered) {
      return Array.isArray(registered.redirectUris) && registered.redirectUris.includes(uri);
    },
    async saveAuthorizationCode(code, registered, user) {
      const flags = flagsFor(code.scope);
      if (!validGrant(registered.id, flags) || code.codeChallengeMethod !== "S256" || !code.codeChallenge || !await activeAccount(payload, user.id)) return false;
      await db.delete(mcpCodes).where(lt(mcpCodes.expiresAt, new Date()));
      await db.insert(mcpCodes).values({
        codeHash: digest(code.authorizationCode), userId: user.id, clientId: registered.id,
        redirectUri: code.redirectUri, challenge: code.codeChallenge, expiresAt: code.expiresAt, ...flags
      });
      return { ...code, client: registered, user };
    },
    async getAuthorizationCode(code) {
      const [row] = await db.select().from(mcpCodes).where(and(eq(mcpCodes.codeHash, digest(code)), gt(mcpCodes.expiresAt, new Date()))).limit(1);
      const registered = row && client(row.clientId);
      if (!row || !registered || !validGrant(row.clientId, row) || !Array.isArray(registered.redirectUris) || !registered.redirectUris.includes(row.redirectUri) || !await activeAccount(payload, row.userId)) return null;
      return { authorizationCode: code, expiresAt: row.expiresAt, redirectUri: row.redirectUri, codeChallenge: row.challenge, codeChallengeMethod: "S256", scope: scopesFor(row.writeEnabled, row), client: registered, user: { id: row.userId } };
    },
    async revokeAuthorizationCode(code) {
      const rows = await db.delete(mcpCodes).where(eq(mcpCodes.codeHash, digest(code.authorizationCode))).returning({ hash: mcpCodes.codeHash });
      return rows.length === 1;
    },
    async saveToken(value, registered, user) {
      if (typeof value.accessToken !== "string" || typeof value.refreshToken !== "string" || !(value.accessTokenExpiresAt instanceof Date) || !(value.refreshTokenExpiresAt instanceof Date) || !await activeAccount(payload, user.id)) return false;
      const scope = normalizedScopes(value.scope?.join(" "));
      if (!scope) return false;
      const flags = flagsFor(scope.split(" "));
      if (!validGrant(registered.id, flags)) return false;
      const now = new Date();
      const hashes = { accessHash: digest(value.accessToken), refreshHash: digest(value.refreshToken), accessExpiresAt: value.accessTokenExpiresAt, ...flags };
      let expiresAt: Date;
      if (user.grantId) {
        // Rotation clears the old pair first. A concurrent revoke cannot be
        // undone by this update, and a second refresh cannot consume the pair.
        const rows = await db.update(mcpGrants).set(hashes).where(and(
          eq(mcpGrants.id, user.grantId), eq(mcpGrants.clientId, registered.id), eq(mcpGrants.userId, user.id),
          isNull(mcpGrants.refreshHash), gt(mcpGrants.expiresAt, now)
        )).returning({ expiresAt: mcpGrants.expiresAt });
        if (!rows[0]) return false;
        expiresAt = rows[0].expiresAt;
      } else {
        expiresAt = new Date(now.getTime() + GRANT_SECONDS * 1000);
        await db.delete(mcpGrants).where(lt(mcpGrants.expiresAt, now));
        await db.insert(mcpGrants).values({ id: randomUUID(), userId: user.id, clientId: registered.id, createdAt: now, expiresAt, ...hashes });
      }
      return { accessToken: value.accessToken, accessTokenExpiresAt: value.accessTokenExpiresAt, refreshToken: value.refreshToken, refreshTokenExpiresAt: expiresAt, scope: scopesFor(flags.writeEnabled, flags), client: registered, user };
    },
    async getRefreshToken(refreshToken) {
      const [row] = await db.select().from(mcpGrants).where(and(eq(mcpGrants.refreshHash, digest(refreshToken)), gt(mcpGrants.expiresAt, new Date()))).limit(1);
      const registered = row && client(row.clientId);
      if (!row || !registered || !validGrant(row.clientId, row) || !await activeAccount(payload, row.userId)) return null;
      return { refreshToken, refreshTokenExpiresAt: row.expiresAt, scope: scopesFor(row.writeEnabled, row), client: registered, user: { id: row.userId, grantId: row.id, expiresAt: row.expiresAt } };
    },
    async revokeToken(value) {
      const rows = await db.update(mcpGrants).set({ accessHash: null, refreshHash: null }).where(eq(mcpGrants.refreshHash, digest(value.refreshToken))).returning({ id: mcpGrants.id });
      return rows.length === 1;
    },
    async getAccessToken(accessToken) {
      const [row] = await db.select().from(mcpGrants).where(and(eq(mcpGrants.accessHash, digest(accessToken)), gt(mcpGrants.accessExpiresAt, new Date()), gt(mcpGrants.expiresAt, new Date()))).limit(1);
      const registered = row && client(row.clientId);
      if (!row || !registered || !validGrant(row.clientId, row) || !await activeAccount(payload, row.userId)) return null;
      return { accessToken, accessTokenExpiresAt: row.accessExpiresAt, scope: scopesFor(row.writeEnabled, row), client: registered, user: { id: row.userId, grantId: row.id, expiresAt: row.expiresAt } };
    },
    async verifyScope(value, scope) { return scope.every((item) => value.scope?.includes(item)); }
  };
  return new OAuth2Server({
    model, authorizationCodeLifetime: 300, accessTokenLifetime: ACCESS_SECONDS, refreshTokenLifetime: GRANT_SECONDS,
    requirePKCE: true, allowEmptyState: false, alwaysIssueNewRefreshToken: true,
    requireClientAuthentication: { authorization_code: false, refresh_token: false }
  });
}

export async function connectedApps(payload: Payload, userId: number) {
  return mcpDb(payload).select({ id: mcpGrants.id, clientId: mcpGrants.clientId, createdAt: mcpGrants.createdAt, expiresAt: mcpGrants.expiresAt, writeEnabled: mcpGrants.writeEnabled, publishEnabled: mcpGrants.publishEnabled, reportingEnabled: mcpGrants.reportingEnabled, manageEnabled: mcpGrants.manageEnabled, pollsEnabled: mcpGrants.pollsEnabled, pollResultsEnabled: mcpGrants.pollResultsEnabled, eventsEnabled: mcpGrants.eventsEnabled })
    .from(mcpGrants).where(and(eq(mcpGrants.userId, userId), gt(mcpGrants.expiresAt, new Date())));
}
export async function revokeConnection(payload: Payload, userId: number, id: string) {
  await mcpDb(payload).delete(mcpGrants).where(and(eq(mcpGrants.id, id), eq(mcpGrants.userId, userId)));
}
