import {
   INVITE_TTL_DAYS,
   createInviteInputSchema,
   redeemInviteInputSchema,
   siteKeySchema,
   type CreateInviteResponse,
   type Invite,
   type ListSiteGuestsResponse,
   type RedeemInviteResponse
} from "@squawk/shared"
import { and, desc, eq, gt, isNull, sql } from "drizzle-orm"
import { alias } from "drizzle-orm/pg-core"
import { Hono } from "hono"
import { assertCsrfSafe, getMemberPrincipal } from "../auth/principal"
import { randomBase62, sha256Hex } from "../auth/secrets"
import { setSessionCookie } from "../auth/session"
import type { AppEnv } from "../context"
import type { Database } from "../db/index"
import {
   invites,
   siteGuests,
   sites,
   tokens,
   users,
   type InviteRow,
   type UserRow
} from "../db/schema"
import { ApiError, conflict, notFound, parseInput, validationError } from "../http/errors"
import { readJsonBody } from "../http/json"
import { clientAddress, createRateLimiter } from "../http/rate-limit"
import { isUuid } from "../uuid"
import { toIsoString, toUserAuthor } from "./views"

/*
 * Guests: people outside the email domain, invited by a member to review one site. A member
 * creates a single-use link; opening it makes the person a guest (`users.guest`), grants the
 * site (`site_guests`) and signs them in. Which sites a guest sees is decided in `principal.ts`.
 */

const INVITE_SECRET_LENGTH = 32
const REDEEMS_PER_ADDRESS_PER_MINUTE = 20

/** Invite management under `/api/sites/:key`, for members only. */
export const siteGuestRoutes = new Hono<AppEnv>()

siteGuestRoutes.get("/:key/guests", async c => {
   const { database } = c.var.dependencies
   await getMemberPrincipal(c)
   const key = parseInput(siteKeySchema, c.req.param("key"))
   const [site] = await database.select().from(sites).where(eq(sites.key, key))
   if (!site) return c.json({ invites: [], guests: [] } satisfies ListSiteGuestsResponse)

   const inviteRows = await database
      .select({ invite: invites, creator: users })
      .from(invites)
      .innerJoin(users, eq(users.id, invites.createdByUserId))
      .where(and(eq(invites.siteId, site.id), pendingCondition(new Date())))
      .orderBy(desc(invites.createdAt))

   const inviter = alias(users, "inviter")
   const guestRows = await database
      .select({ grant: siteGuests, guest: users, inviter })
      .from(siteGuests)
      .innerJoin(users, eq(users.id, siteGuests.userId))
      .leftJoin(inviter, eq(inviter.id, siteGuests.invitedByUserId))
      .where(and(eq(siteGuests.siteId, site.id), eq(users.guest, true)))
      .orderBy(desc(siteGuests.grantedAt))

   const response: ListSiteGuestsResponse = {
      invites: inviteRows.map(row => toInviteView(row.invite, key, row.creator)),
      guests: guestRows.map(row => ({
         user: toUserAuthor(row.guest),
         invitedBy: row.inviter ? toUserAuthor(row.inviter) : null,
         grantedAt: toIsoString(row.grant.grantedAt)
      }))
   }
   return c.json(response)
})

/** Creates a single-use invite link. The secret is in this response only. */
siteGuestRoutes.post("/:key/invites", async c => {
   const { database, config } = c.var.dependencies
   const { user } = await getMemberPrincipal(c)
   const key = parseInput(siteKeySchema, c.req.param("key"))
   const email = parseInput(createInviteInputSchema, await readJsonBody(c)).email.toLowerCase()

   // An invite signs its holder in as this address, so it must never stand for a member.
   const domain = email.split("@").at(-1) ?? ""
   if (config.oidc?.allowedEmailDomains.includes(domain)) {
      throw validationError(`People at ${domain} sign in with their own account`)
   }
   const [existing] = await database.select().from(users).where(eq(users.email, email))
   if (existing && !existing.guest) throw conflict(`${email} is already a member`)

   const secret = randomBase62(INVITE_SECRET_LENGTH)
   const now = new Date()
   const invite = await database.transaction(async transaction => {
      await transaction.insert(sites).values({ key }).onConflictDoNothing()
      const [site] = await transaction.select().from(sites).where(eq(sites.key, key))
      if (!site) throw new Error("Site row missing after upsert")

      // Only the newest link for an address works.
      await transaction
         .update(invites)
         .set({ revokedAt: now })
         .where(and(eq(invites.siteId, site.id), eq(invites.email, email), pendingCondition(now)))
      const [inserted] = await transaction
         .insert(invites)
         .values({
            siteId: site.id,
            email,
            hash: sha256Hex(secret),
            createdByUserId: user.id,
            expiresAt: new Date(now.getTime() + INVITE_TTL_DAYS * 24 * 60 * 60 * 1000)
         })
         .returning()
      if (!inserted) throw new Error("Invite insert returned no row")
      return inserted
   })

   const response: CreateInviteResponse = {
      invite: toInviteView(invite, key, user),
      url: `${config.publicUrl}/invite#${secret}`
   }
   return c.json(response, 201)
})

siteGuestRoutes.delete("/:key/invites/:id", async c => {
   const { database } = c.var.dependencies
   await getMemberPrincipal(c)
   const key = parseInput(siteKeySchema, c.req.param("key"))
   const id = c.req.param("id")
   if (!isUuid(id)) throw notFound("Invite not found")

   const [row] = await database
      .select({ invite: invites })
      .from(invites)
      .innerJoin(sites, eq(sites.id, invites.siteId))
      .where(and(eq(invites.id, id), eq(sites.key, key)))
   if (!row) throw notFound("Invite not found")
   if (!row.invite.revokedAt && !row.invite.redeemedAt) {
      await database.update(invites).set({ revokedAt: new Date() }).where(eq(invites.id, id))
   }
   return c.body(null, 204)
})

/**
 * Removes the guest from the site and ends every session and token of the guest, also those
 * used for other sites: a guest who keeps other sites needs a new invite to sign in again.
 */
siteGuestRoutes.delete("/:key/guests/:userId", async c => {
   const { database } = c.var.dependencies
   await getMemberPrincipal(c)
   const key = parseInput(siteKeySchema, c.req.param("key"))
   const userId = c.req.param("userId")
   if (!isUuid(userId)) throw notFound("Guest not found")

   await database.transaction(async transaction => {
      const [row] = await transaction
         .select({ site: sites, guest: users })
         .from(siteGuests)
         .innerJoin(sites, eq(sites.id, siteGuests.siteId))
         .innerJoin(users, eq(users.id, siteGuests.userId))
         .where(and(eq(sites.key, key), eq(siteGuests.userId, userId), eq(users.guest, true)))
      if (!row) throw notFound("Guest not found")

      const now = new Date()
      await transaction
         .delete(siteGuests)
         .where(and(eq(siteGuests.siteId, row.site.id), eq(siteGuests.userId, userId)))
      await transaction
         .update(invites)
         .set({ revokedAt: now })
         .where(
            and(
               eq(invites.siteId, row.site.id),
               eq(invites.email, row.guest.email),
               pendingCondition(now)
            )
         )
      await endGuestSessions(transaction, row.guest)
   })
   return c.body(null, 204)
})

/** Redeeming an invite, under `/api/invites`. Unauthenticated: the secret is the credential. */
export function createInviteRoutes(): Hono<AppEnv> {
   const routes = new Hono<AppEnv>()
   const redeemLimiter = createRateLimiter(REDEEMS_PER_ADDRESS_PER_MINUTE, 60_000)

   routes.post("/redeem", async c => {
      const { database, config, logger } = c.var.dependencies
      // The response sets a session cookie, so it gets the same origin rule as cookie writes.
      assertCsrfSafe(c)
      const { secret } = parseInput(redeemInviteInputSchema, await readJsonBody(c))
      if (!redeemLimiter.tryConsume(clientAddress(c))) {
         throw new ApiError(429, "rate_limited", "Too many attempts, try again in a minute")
      }

      const { guest, siteKey } = await database.transaction(async transaction => {
         const now = new Date()
         const [invite] = await transaction
            .update(invites)
            .set({ redeemedAt: now })
            .where(and(eq(invites.hash, sha256Hex(secret)), pendingCondition(now)))
            .returning()
         if (!invite) throw notFound("This invite link is invalid, used, revoked or expired")

         // Throwing below rolls the redemption back, so the link stays usable.
         await transaction
            .insert(users)
            .values({ email: invite.email, guest: true })
            .onConflictDoNothing()
         const [user] = await transaction
            .update(users)
            .set({ lastLoginAt: now })
            .where(eq(users.email, invite.email))
            .returning()
         if (!user) throw new Error("Guest user missing after upsert")
         if (!user.guest) throw conflict("This address belongs to a member; sign in instead")

         await transaction
            .insert(siteGuests)
            .values({
               siteId: invite.siteId,
               userId: user.id,
               invitedByUserId: invite.createdByUserId,
               grantedAt: now
            })
            .onConflictDoUpdate({
               target: [siteGuests.siteId, siteGuests.userId],
               set: { invitedByUserId: invite.createdByUserId, grantedAt: now }
            })
         const [site] = await transaction
            .select({ key: sites.key })
            .from(sites)
            .where(eq(sites.id, invite.siteId))
         if (!site) throw new Error("Invite points to a missing site")
         return { guest: user, siteKey: site.key }
      })

      await setSessionCookie(c, config, guest)
      logger.info("guest redeemed invite", { userId: guest.id, siteKey })
      const response: RedeemInviteResponse = { siteKey, user: toUserAuthor(guest) }
      return c.json(response)
   })

   return routes
}

/** Ends all cookie sessions (via the session version) and revokes all tokens of the guest. */
async function endGuestSessions(database: Database, guest: UserRow): Promise<void> {
   await database
      .update(users)
      .set({ sessionVersion: sql`${users.sessionVersion} + 1` })
      .where(and(eq(users.id, guest.id), eq(users.guest, true)))
   await database
      .update(tokens)
      .set({ revokedAt: new Date() })
      .where(and(eq(tokens.createdByUserId, guest.id), isNull(tokens.revokedAt)))
}

function pendingCondition(now: Date) {
   return and(isNull(invites.redeemedAt), isNull(invites.revokedAt), gt(invites.expiresAt, now))
}

function toInviteView(invite: InviteRow, siteKey: string, creator: UserRow): Invite {
   return {
      id: invite.id,
      siteKey,
      email: invite.email,
      createdBy: toUserAuthor(creator),
      createdAt: toIsoString(invite.createdAt),
      expiresAt: toIsoString(invite.expiresAt)
   }
}
