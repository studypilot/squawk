import { eq, inArray, sql, type SQL } from "drizzle-orm"
import type { Context } from "hono"
import type { AppEnv } from "../context"
import type { Database } from "../db/index"
import {
   siteGuests,
   sites,
   squawks,
   tokens,
   users,
   type SquawkRow,
   type TokenRow,
   type UserRow
} from "../db/schema"
import { ApiError, forbidden, notFound } from "../http/errors"
import { sha256Hex } from "./secrets"
import { readSession } from "./session"
import { ensureUser, findUserById } from "./users"

export type TokenWithSite = TokenRow & { siteKey: string | null }

export type Principal =
   | {
        kind: "user"
        user: UserRow
        /** The login token the request used; null for the session cookie or the dev user. */
        viaToken: TokenWithSite | null
        allowedSites: string[] | null
     }
   | { kind: "agent"; token: TokenWithSite; allowedSites: string[] | null }

export type UserPrincipal = Extract<Principal, { kind: "user" }>

/*
 * `allowedSites` is the one access rule for sites: null means every site, otherwise the caller
 * sees exactly these site keys and everything else looks like it does not exist. It comes from a
 * site-restricted token or, for guests, from their `site_guests` rows, read on every request so
 * that revoking a guest takes effect immediately.
 */

const LAST_USED_UPDATE_INTERVAL_MS = 60_000
const safeMethods = new Set(["GET", "HEAD", "OPTIONS"])

/**
 * Resolves who is calling, or throws 401. A bearer token wins; otherwise the session cookie,
 * otherwise the development user if configured. Cookie-style credentials are checked for CSRF.
 */
export async function getPrincipal(c: Context<AppEnv>): Promise<Principal> {
   const cached = c.get("principal")
   if (cached) return cached
   const principal = await resolvePrincipal(c)
   c.set("principal", principal)
   return principal
}

export function isGuest(principal: Principal): boolean {
   return principal.kind === "user" && principal.user.guest
}

/**
 * Members only: a person signed in through OIDC (or the dev user), with the session cookie or a
 * login token. Agent tokens and guests get 403. Guards token management and invites.
 */
export async function getMemberPrincipal(c: Context<AppEnv>): Promise<UserPrincipal> {
   const principal = await getPrincipal(c)
   if (principal.kind !== "user") throw forbidden("Agent tokens cannot manage tokens or invites")
   if (principal.user.guest) throw forbidden("Guests cannot manage tokens or invites")
   return principal
}

/**
 * A signed-in browser session (or the dev user), as required for approving device logins and
 * for the popup login. Tokens of either kind get 403, and guests too unless `allowGuests` is
 * set: the popup login gives them an overlay token, but they cannot approve device logins.
 */
export async function getSessionUser(
   c: Context<AppEnv>,
   options: { allowGuests?: boolean } = {}
): Promise<UserRow> {
   const principal = await getPrincipal(c)
   if (principal.kind !== "user" || principal.viaToken) {
      throw forbidden("Do this from the browser while signed in, not with a token")
   }
   if (principal.user.guest && !options.allowGuests)
      throw forbidden("Guests cannot approve device logins")
   return principal.user
}

/** Sites outside `allowedSites` look like they do not exist. */
export function assertSiteAccess(principal: Principal, siteKey: string): void {
   if (principal.allowedSites !== null && !principal.allowedSites.includes(siteKey)) {
      throw notFound("Site not found")
   }
}

/** Condition on `sites.key` for the sites the caller may see; undefined when that is all. */
export function allowedSitesCondition(principal: Principal): SQL | undefined {
   if (principal.allowedSites === null) return undefined
   if (principal.allowedSites.length === 0) return sql`false`
   return inArray(sites.key, principal.allowedSites)
}

/** True for the caller's own drafts. Drafts belong to the user, whichever client wrote them. */
export function isOwnDraft(
   principal: Principal,
   squawk: Pick<SquawkRow, "status" | "authorUserId">
): boolean {
   return (
      squawk.status === "draft" &&
      principal.kind === "user" &&
      squawk.authorUserId === principal.user.id
   )
}

/**
 * Drafts exist only for their author, and a guest sees only the squawks they wrote themselves:
 * the team's own squawks on a site stay internal. Everyone else gets a 404 as if they did not
 * exist. The list and count queries use `guestOwnSquawksCondition` for the same rule.
 */
export function assertSquawkVisible(
   principal: Principal,
   squawk: Pick<SquawkRow, "status" | "authorUserId">
): void {
   if (squawk.status === "draft" && !isOwnDraft(principal, squawk)) {
      throw notFound("Squawk not found")
   }
   if (isGuest(principal) && squawk.authorUserId !== guestUserId(principal)) {
      throw notFound("Squawk not found")
   }
}

/** Condition on `squawks` limiting a guest to their own squawks; undefined for everyone else. */
export function guestOwnSquawksCondition(principal: Principal): SQL | undefined {
   if (!isGuest(principal)) return undefined
   return eq(squawks.authorUserId, guestUserId(principal))
}

function guestUserId(principal: Principal): string {
   if (principal.kind !== "user") throw new Error("Only users can be guests")
   return principal.user.id
}

/**
 * Column values for rows written by this principal. Login tokens write as their human; a CLI
 * login token also records itself, which marks the row as written by the user's agent.
 */
export function authorColumns(principal: Principal): {
   authorUserId: string | null
   authorTokenId: string | null
} {
   if (principal.kind === "agent") return { authorUserId: null, authorTokenId: principal.token.id }
   const agentTokenId = principal.viaToken?.client === "cli" ? principal.viaToken.id : null
   return { authorUserId: principal.user.id, authorTokenId: agentTokenId }
}

async function resolvePrincipal(c: Context<AppEnv>): Promise<Principal> {
   const { config, database } = c.var.dependencies

   const authorization = c.req.header("authorization")
   if (authorization) return resolveBearer(c, authorization)

   const session = await readSession(c, config)
   const sessionUser = session ? await findUserById(database, session.userId) : null
   if (sessionUser && session?.version === sessionUser.sessionVersion) {
      assertCsrfSafe(c)
      return userPrincipal(database, sessionUser, null)
   }

   if (config.devUserEmail) {
      assertCsrfSafe(c)
      const user = await ensureUser(database, config.devUserEmail)
      return userPrincipal(database, user, null)
   }

   throw new ApiError(401, "unauthorized", "Sign in or send a bearer token")
}

async function resolveBearer(c: Context<AppEnv>, authorization: string): Promise<Principal> {
   const { database } = c.var.dependencies
   const match = /^Bearer\s+(\S+)$/i.exec(authorization)
   if (!match?.[1]) {
      throw new ApiError(401, "unauthorized", "Authorization header must be `Bearer <token>`")
   }

   const [row] = await database
      .select({ token: tokens, siteKey: sites.key, user: users })
      .from(tokens)
      .innerJoin(users, eq(users.id, tokens.createdByUserId))
      .leftJoin(sites, eq(sites.id, tokens.siteId))
      .where(eq(tokens.hash, sha256Hex(match[1])))

   const now = new Date()
   const isUsable =
      row &&
      !row.token.revokedAt &&
      (!row.token.expiresAt || row.token.expiresAt > now) &&
      row.token.sessionVersion >= row.user.sessionVersion
   if (!row || !isUsable) {
      throw new ApiError(401, "unauthorized", "Token is invalid, revoked or expired")
   }

   const lastUsedAt = row.token.lastUsedAt
   if (!lastUsedAt || now.getTime() - lastUsedAt.getTime() > LAST_USED_UPDATE_INTERVAL_MS) {
      await database.update(tokens).set({ lastUsedAt: now }).where(eq(tokens.id, row.token.id))
   }

   const token: TokenWithSite = { ...row.token, lastUsedAt: now, siteKey: row.siteKey }
   if (token.kind === "login") return userPrincipal(database, row.user, token)
   if (row.user.guest) {
      throw new ApiError(401, "unauthorized", "Token is invalid, revoked or expired")
   }
   return { kind: "agent", token, allowedSites: token.siteKey === null ? null : [token.siteKey] }
}

/** Members see every site, guests their granted ones; a site-restricted token narrows either. */
async function userPrincipal(
   database: Database,
   user: UserRow,
   viaToken: TokenWithSite | null
): Promise<UserPrincipal> {
   let allowedSites = user.guest ? await guestSiteKeys(database, user.id) : null
   const tokenSite = viaToken?.siteKey ?? null
   if (tokenSite !== null) {
      allowedSites = (allowedSites ?? [tokenSite]).filter(key => key === tokenSite)
   }
   return { kind: "user", user, viaToken, allowedSites }
}

async function guestSiteKeys(database: Database, userId: string): Promise<string[]> {
   const rows = await database
      .select({ key: sites.key })
      .from(siteGuests)
      .innerJoin(sites, eq(sites.id, siteGuests.siteId))
      .where(eq(siteGuests.userId, userId))
   return rows.map(row => row.key)
}

/**
 * Cookie-authenticated writes must come from the server's own origin: browsers send `Origin` on
 * every cross-origin request (forms included), so a foreign one is refused outright. The body
 * must also be JSON (or the multipart squawk upload), which plain HTML forms cannot send and
 * cross-origin scripts can only send after a CORS preflight that `/api` never grants with
 * credentials. A DELETE carries no body and always needs that preflight, so only the origin rule
 * applies to it.
 */
export function assertCsrfSafe(c: Context<AppEnv>): void {
   const method = c.req.method
   if (safeMethods.has(method)) return

   const origin = c.req.header("origin")
   const ownOrigin = new URL(c.var.dependencies.config.publicUrl).origin
   if (origin !== undefined && origin !== ownOrigin) {
      throw forbidden("Cookie-authenticated writes must come from the inbox origin")
   }
   if (method === "DELETE") return

   const contentType = (c.req.header("content-type") ?? "").toLowerCase()
   if (contentType.startsWith("application/json")) return
   const isSquawkUpload = method === "POST" && c.req.path === "/api/squawks"
   if (isSquawkUpload && contentType.startsWith("multipart/form-data")) return

   throw forbidden("Cookie-authenticated writes must send Content-Type: application/json")
}
