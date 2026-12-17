import { randomUUID } from "node:crypto"
import {
   connectResponseSchema,
   createInviteResponseSchema,
   createTokenResponseSchema,
   listSiteGuestsResponseSchema,
   listSitesResponseSchema,
   listSquawksResponseSchema,
   meResponseSchema,
   redeemInviteResponseSchema,
   squawkDetailSchema,
   type SquawkDetail
} from "@squawk/shared"
import { eq } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { sha256Hex } from "../auth/secrets"
import { createSessionToken, SESSION_COOKIE_NAME } from "../auth/session"
import { insertLoginToken } from "../auth/tokens"
import { recordLogin } from "../auth/users"
import { invites, users, type UserRow } from "../db/schema"
import {
   createTestContext,
   screenshotMetadata,
   squawkForm,
   tinyPng,
   type Credentials,
   type TestContext
} from "../testing/test-context"

const grantedSite = "reflekt.staging.example.com"
const secretSite = "secret-feature"

let context: TestContext
let member: UserRow
let memberCookie: Credentials
let secretSquawk: SquawkDetail
let teamSquawk: SquawkDetail

beforeAll(async () => {
   context = await createTestContext({
      oidc: {
         issuer: "https://accounts.example.com",
         clientId: "client",
         clientSecret: "secret",
         allowedEmailDomains: ["team.example"],
         hostedDomain: null
      }
   })
   const signedIn = await context.signIn("moritz@team.example")
   member = signedIn.user
   memberCookie = { cookie: signedIn.cookie }
   secretSquawk = await createSquawk(secretSite, memberCookie, tinyPng)
   teamSquawk = await createSquawk(grantedSite, memberCookie, tinyPng)
})

afterAll(() => context.close())

async function createSquawk(
   siteKey: string,
   as: Credentials,
   screenshot?: Buffer,
   extra: Record<string, unknown> = {}
): Promise<SquawkDetail> {
   const response = await context.request("POST", "/api/squawks", {
      credentials: as,
      body: squawkForm(
         {
            siteKey,
            page: "/",
            body: `On ${siteKey}`,
            ...(screenshot ? { screenshot: screenshotMetadata } : {}),
            ...extra
         },
         screenshot
      )
   })
   expect(response.status).toBe(201)
   return squawkDetailSchema.parse(await response.json())
}

function sitePath(siteKey: string, rest: string): string {
   return `/api/sites/${encodeURIComponent(siteKey)}${rest}`
}

async function invite(email: string, siteKey = grantedSite, as: Credentials = memberCookie) {
   const response = await context.request("POST", sitePath(siteKey, "/invites"), {
      credentials: as,
      json: { email }
   })
   expect(response.status).toBe(201)
   const created = createInviteResponseSchema.parse(await response.json())
   return { ...created, secret: created.url.split("#")[1] ?? "" }
}

function redeem(secret: string, headers: Record<string, string> = {}): Promise<Response> {
   // Each call from its own address, so the redeem rate limit does not interfere.
   return context.request("POST", "/api/invites/redeem", {
      json: { secret },
      headers: { "X-Forwarded-For": randomUUID(), ...headers }
   })
}

function sessionCookieOf(response: Response): string {
   const setCookie = response.headers.get("set-cookie") ?? ""
   const match = new RegExp(`${SESSION_COOKIE_NAME}=[^;]+`).exec(setCookie)
   if (!match) throw new Error("No session cookie set")
   return match[0]
}

/** Invites `email` to `siteKey`, redeems the link and returns the guest's cookie. */
async function signInGuest(email: string, siteKey = grantedSite): Promise<Credentials> {
   const { secret } = await invite(email, siteKey)
   const response = await redeem(secret)
   expect(response.status).toBe(200)
   return { cookie: sessionCookieOf(response) }
}

async function overlayTokenFor(guest: Credentials): Promise<Credentials> {
   const response = await context.request("POST", "/api/auth/connect", {
      credentials: guest,
      json: { origin: `https://${grantedSite}` }
   })
   expect(response.status).toBe(200)
   return { bearer: connectResponseSchema.parse(await response.json()).token }
}

async function siteKeys(as: Credentials): Promise<string[]> {
   const response = await context.request("GET", "/api/sites", { credentials: as })
   expect(response.status).toBe(200)
   return listSitesResponseSchema.parse(await response.json()).items.map(site => site.key)
}

async function listedSiteKeys(query: string, as: Credentials): Promise<string[]> {
   const response = await context.request("GET", `/api/squawks?${query}`, { credentials: as })
   expect(response.status).toBe(200)
   return listSquawksResponseSchema.parse(await response.json()).items.map(item => item.siteKey)
}

describe("invites", () => {
   it("creates a single-use link whose secret is stored hashed", async () => {
      const { invite: created, url, secret } = await invite("Teacher@School.example")
      expect(url).toBe(`http://squawk.test/invite#${secret}`)
      expect(secret).toMatch(/^[A-Za-z0-9]{32}$/)
      expect(created).toMatchObject({
         siteKey: grantedSite,
         email: "teacher@school.example",
         createdBy: { email: "moritz@team.example" }
      })
      const expiresInDays = (Date.parse(created.expiresAt) - Date.now()) / 86_400_000
      expect(expiresInDays).toBeGreaterThan(13.9)
      expect(expiresInDays).toBeLessThanOrEqual(14)

      const [row] = await context.database.select().from(invites).where(eq(invites.id, created.id))
      expect(row?.hash).toBe(sha256Hex(secret))
      expect(JSON.stringify(row)).not.toContain(secret)

      const first = await redeem(secret)
      expect(first.status).toBe(200)
      expect(redeemInviteResponseSchema.parse(await first.json())).toMatchObject({
         siteKey: grantedSite,
         user: { email: "teacher@school.example" }
      })
      expect((await redeem(secret)).status).toBe(404)
   })

   it("signs the guest in and reports them as a guest", async () => {
      const guest = await signInGuest("me-check@school.example")
      const response = await context.request("GET", "/api/me", { credentials: guest })
      expect(meResponseSchema.parse(await response.json())).toMatchObject({
         principal: { kind: "user", email: "me-check@school.example" },
         guest: true
      })
      const memberMe = await context.request("GET", "/api/me", { credentials: memberCookie })
      expect(meResponseSchema.parse(await memberMe.json()).guest).toBe(false)
   })

   it("creates the site when it does not exist yet, also for keys with slashes", async () => {
      const guest = await signInGuest("slash@school.example", "feature/new-site")
      expect(await siteKeys(guest)).toEqual(["feature/new-site"])
   })

   it("refuses expired links", async () => {
      const { invite: created, secret } = await invite("late@school.example")
      await context.database
         .update(invites)
         .set({ expiresAt: new Date(Date.now() - 1000) })
         .where(eq(invites.id, created.id))
      expect((await redeem(secret)).status).toBe(404)
   })

   it("keeps only the newest link for an address working", async () => {
      const older = await invite("twice@school.example")
      const newer = await invite("twice@school.example")
      expect((await redeem(older.secret)).status).toBe(404)
      expect((await redeem(newer.secret)).status).toBe(200)
   })

   it("never stands for a member: refuses member addresses and the allowed domains", async () => {
      await context.signIn("colleague@elsewhere.example")
      const memberAddress = await context.request("POST", sitePath(grantedSite, "/invites"), {
         credentials: memberCookie,
         json: { email: "colleague@elsewhere.example" }
      })
      expect(memberAddress.status).toBe(409)

      const domainAddress = await context.request("POST", sitePath(grantedSite, "/invites"), {
         credentials: memberCookie,
         json: { email: "someone@team.example" }
      })
      expect(domainAddress.status).toBe(400)
   })

   it("does not redeem into a member who signed up after the invite was sent", async () => {
      const { secret } = await invite("became-member@school.example")
      await context.signIn("became-member@school.example")
      const response = await redeem(secret)
      expect(response.status).toBe(409)
      expect(response.headers.get("set-cookie")).toBeNull()
   })

   it("refuses a redeem posted from a foreign origin", async () => {
      const { secret } = await invite("csrf@school.example")
      const response = await redeem(secret, { Origin: "https://evil.example" })
      expect(response.status).toBe(403)
      expect((await redeem(secret)).status).toBe(200)
   })

   it("lets members with a CLI login invite, but not agent tokens", async () => {
      const cli = await context.createToken({ kind: "login", client: "cli", createdBy: member })
      await invite("via-cli@school.example", grantedSite, { bearer: cli.secret })

      const agent = await context.createToken({ kind: "agent", createdBy: member })
      for (const [method, path, json] of [
         ["POST", sitePath(grantedSite, "/invites"), { email: "x@school.example" }],
         ["GET", sitePath(grantedSite, "/guests"), undefined]
      ] as const) {
         const response = await context.request(method, path, {
            credentials: { bearer: agent.secret },
            json
         })
         expect(response.status).toBe(403)
      }
   })
})

describe("guest access", () => {
   let guest: Credentials
   let overlay: Credentials

   beforeAll(async () => {
      guest = await signInGuest("milde@school.example")
      overlay = await overlayTokenFor(guest)
      await createSquawk(grantedSite, guest)
   })

   it("lists only the granted sites", async () => {
      for (const as of [guest, overlay]) {
         expect(await siteKeys(as)).toEqual([grantedSite])
      }
      expect(await siteKeys(memberCookie)).toEqual(
         expect.arrayContaining([grantedSite, secretSite])
      )
   })

   it("never lists squawks of other sites", async () => {
      for (const as of [guest, overlay]) {
         for (const query of ["status=all", "status=open", "status=resolved", "unread=true"]) {
            const keys = await listedSiteKeys(query, as)
            expect(keys.every(key => key === grantedSite)).toBe(true)
         }
         expect(await listedSiteKeys("status=all", as)).toContain(grantedSite)
         const filtered = await context.request(
            "GET",
            `/api/squawks?site=${encodeURIComponent(secretSite)}&status=all`,
            { credentials: as }
         )
         expect(filtered.status).toBe(404)
      }
   })

   it("cannot read or act on a squawk of another site through any route", async () => {
      const screenshotId = secretSquawk.screenshot?.id ?? ""
      expect(screenshotId).not.toBe("")
      const byNumber = encodeURIComponent(`${secretSite}#${secretSquawk.number}`)
      for (const as of [guest, overlay]) {
         const attempts: [string, string, unknown][] = [
            ["GET", `/api/squawks/${secretSquawk.id}`, undefined],
            ["GET", `/api/squawks/${byNumber}`, undefined],
            ["GET", `/api/screenshots/${screenshotId}`, undefined],
            ["POST", `/api/squawks/${secretSquawk.id}/comments`, { body: "Hi" }],
            ["PATCH", `/api/squawks/${secretSquawk.id}`, { status: "resolved" }],
            ["DELETE", `/api/squawks/${secretSquawk.id}`, undefined],
            ["PUT", `/api/squawks/${secretSquawk.id}/read`, {}],
            ["DELETE", `/api/squawks/${secretSquawk.id}/read`, undefined],
            ["PUT", `/api/squawks/${secretSquawk.id}/working`, {}],
            ["DELETE", `/api/squawks/${secretSquawk.id}/working`, undefined],
            ["PATCH", sitePath(secretSite, ""), { displayName: "Mine now" }]
         ]
         for (const [method, path, json] of attempts) {
            const response = await context.request(method, path, { credentials: as, json })
            expect({ method, path, status: response.status }).toEqual({ method, path, status: 404 })
         }

         const create = await context.request("POST", "/api/squawks", {
            credentials: as,
            body: squawkForm({ siteKey: secretSite, page: "/", body: "Sneaky" })
         })
         expect(create.status).toBe(404)
      }

      const unchanged = await context.request("GET", `/api/squawks/${secretSquawk.id}`, {
         credentials: memberCookie
      })
      expect(squawkDetailSchema.parse(await unchanged.json())).toMatchObject({
         status: "open",
         commentCount: 0
      })
   })

   it("sees only its own squawks on its site, not the team's", async () => {
      const screenshotId = teamSquawk.screenshot?.id ?? ""
      expect(screenshotId).not.toBe("")
      const byNumber = encodeURIComponent(`${grantedSite}#${teamSquawk.number}`)
      for (const as of [guest, overlay]) {
         const listResponse = await context.request(
            "GET",
            `/api/squawks?site=${encodeURIComponent(grantedSite)}&status=all`,
            { credentials: as }
         )
         const listed = listSquawksResponseSchema.parse(await listResponse.json()).items
         expect(listed.length).toBeGreaterThan(0)
         expect(
            listed.every(
               item => item.author.kind === "user" && item.author.email === "milde@school.example"
            )
         ).toBe(true)

         const attempts: [string, string, unknown][] = [
            ["GET", `/api/squawks/${teamSquawk.id}`, undefined],
            ["GET", `/api/squawks/${byNumber}`, undefined],
            ["GET", `/api/screenshots/${screenshotId}`, undefined],
            ["POST", `/api/squawks/${teamSquawk.id}/comments`, { body: "Hi" }],
            ["PATCH", `/api/squawks/${teamSquawk.id}`, { status: "resolved" }],
            ["PUT", `/api/squawks/${teamSquawk.id}/read`, {}],
            ["DELETE", `/api/squawks/${teamSquawk.id}/working`, undefined]
         ]
         for (const [method, path, json] of attempts) {
            const response = await context.request(method, path, { credentials: as, json })
            expect({ method, path, status: response.status }).toEqual({ method, path, status: 404 })
         }
      }
   })

   it("sees the team's replies on its own squawks and counts only its own squawks", async () => {
      const email = "counter@school.example"
      const counter = await signInGuest(email, "count-site")
      await createSquawk("count-site", memberCookie)
      await createSquawk("count-site", memberCookie)
      const own = await createSquawk("count-site", counter)
      const reply = await context.request("POST", `/api/squawks/${own.id}/comments`, {
         credentials: memberCookie,
         json: { body: "Fixed, have a look" }
      })
      expect(reply.status).toBe(201)

      const shown = await context.request("GET", `/api/squawks/${own.id}`, { credentials: counter })
      expect(squawkDetailSchema.parse(await shown.json()).comments).toEqual(
         expect.arrayContaining([expect.objectContaining({ body: "Fixed, have a look" })])
      )

      const sitesResponse = await context.request("GET", "/api/sites", { credentials: counter })
      const [site] = listSitesResponseSchema.parse(await sitesResponse.json()).items
      expect(site).toMatchObject({ key: "count-site", openCount: 1, resolvedCount: 0 })
      const memberSites = await context.request("GET", "/api/sites", { credentials: memberCookie })
      const memberSite = listSitesResponseSchema
         .parse(await memberSites.json())
         .items.find(entry => entry.key === "count-site")
      expect(memberSite).toMatchObject({ openCount: 3 })
   })

   it("lists, shows, creates, replies, resolves, drafts and sees screenshots on its site", async () => {
      for (const as of [guest, overlay]) {
         const created = await createSquawk(grantedSite, as, tinyPng)
         expect(created.author).toMatchObject({ email: "milde@school.example", agent: null })

         const shown = await context.request("GET", `/api/squawks/${created.id}`, {
            credentials: as
         })
         expect(shown.status).toBe(200)
         const screenshot = await context.request("GET", created.screenshot?.url ?? "", {
            credentials: as
         })
         expect(screenshot.status).toBe(200)

         const reply = await context.request("POST", `/api/squawks/${created.id}/comments`, {
            credentials: as,
            json: { body: "More detail" }
         })
         expect(reply.status).toBe(201)
         const resolved = await context.request("PATCH", `/api/squawks/${created.id}`, {
            credentials: as,
            json: { status: "resolved" }
         })
         expect(resolved.status).toBe(200)

         const draft = await createSquawk(grantedSite, as, undefined, { draft: true })
         const submitted = await context.request("POST", "/api/squawks/submit", {
            credentials: as,
            json: { ids: [draft.id] }
         })
         expect(submitted.status).toBe(200)
      }
   })

   it("cannot manage tokens, invite, list guests, approve device logins or rename sites", async () => {
      const forbiddenCalls: [string, string, unknown][] = [
         ["GET", "/api/tokens", undefined],
         ["POST", "/api/tokens", { name: "mine" }],
         ["POST", "/api/tokens", { name: "mine", siteKey: grantedSite }],
         ["POST", sitePath(grantedSite, "/invites"), { email: "friend@school.example" }],
         ["GET", sitePath(grantedSite, "/guests"), undefined],
         ["DELETE", sitePath(grantedSite, `/invites/${randomUUID()}`), undefined],
         ["DELETE", sitePath(grantedSite, `/guests/${member.id}`), undefined],
         ["GET", "/api/auth/device/info?userCode=ABCD-EFGH", undefined],
         ["POST", "/api/auth/device/approve", { userCode: "ABCD-EFGH" }],
         ["POST", "/api/auth/device/deny", { userCode: "ABCD-EFGH" }],
         ["PATCH", sitePath(grantedSite, ""), { displayName: "Renamed" }]
      ]
      for (const as of [guest, overlay]) {
         for (const [method, path, json] of forbiddenCalls) {
            const response = await context.request(method, path, { credentials: as, json })
            expect({ method, path, status: response.status }).toEqual({ method, path, status: 403 })
         }
      }
   })

   it("can revoke its own overlay token, but no one else's", async () => {
      const memberAgent = await context.createToken({ kind: "agent", createdBy: member })
      const foreign = await context.request("DELETE", `/api/tokens/${memberAgent.token.id}`, {
         credentials: guest
      })
      expect(foreign.status).toBe(404)

      const own = await overlayTokenFor(guest)
      const me = await context.request("GET", "/api/me", { credentials: own })
      const ownId = meResponseSchema.parse(await me.json()).token?.id
      const signOut = await context.request("DELETE", `/api/tokens/${ownId}`, { credentials: own })
      expect(signOut.status).toBe(204)
      expect((await context.request("GET", "/api/me", { credentials: own })).status).toBe(401)
   })

   it("cannot use the device-code flow to mint a token", async () => {
      const start = await context.request("POST", "/api/auth/device", {
         json: { kind: "cli", label: "laptop" },
         headers: { "X-Forwarded-For": randomUUID() }
      })
      const { userCode } = (await start.json()) as { userCode: string }
      const approve = await context.request("POST", "/api/auth/device/approve", {
         credentials: guest,
         json: { userCode }
      })
      expect(approve.status).toBe(403)
   })

   it("cannot submit its old drafts on a site it lost", async () => {
      const email = "drafter@school.example"
      const drafter = await signInGuest(email, "draft-site")
      const draft = await createSquawk("draft-site", drafter, undefined, { draft: true })
      const guestsResponse = await context.request("GET", sitePath("draft-site", "/guests"), {
         credentials: memberCookie
      })
      const { guests } = listSiteGuestsResponseSchema.parse(await guestsResponse.json())
      const guestId = guests.find(entry => entry.user.email === email)?.user.id
      await context.request("DELETE", sitePath("draft-site", `/guests/${guestId}`), {
         credentials: memberCookie
      })

      const again = await signInGuest(email, grantedSite)
      const submitted = await context.request("POST", "/api/squawks/submit", {
         credentials: again,
         json: { ids: [draft.id] }
      })
      expect(submitted.status).toBe(404)
   })
})

describe("revoking", () => {
   it("lists pending invites and guests, and revokes a pending invite", async () => {
      await signInGuest("listed@school.example", "list-site")
      const { invite: pending, secret } = await invite("pending@school.example", "list-site")

      const response = await context.request("GET", sitePath("list-site", "/guests"), {
         credentials: memberCookie
      })
      const listed = listSiteGuestsResponseSchema.parse(await response.json())
      expect(listed.invites.map(entry => entry.email)).toEqual(["pending@school.example"])
      expect(listed.guests).toEqual([
         expect.objectContaining({
            user: expect.objectContaining({ email: "listed@school.example" }),
            invitedBy: expect.objectContaining({ email: "moritz@team.example" })
         })
      ])

      const revoke = await context.request(
         "DELETE",
         sitePath("list-site", `/invites/${pending.id}`),
         {
            credentials: memberCookie
         }
      )
      expect(revoke.status).toBe(204)
      expect((await redeem(secret)).status).toBe(404)

      const unknownSite = await context.request("GET", sitePath("never-seen", "/guests"), {
         credentials: memberCookie
      })
      expect(listSiteGuestsResponseSchema.parse(await unknownSite.json())).toEqual({
         invites: [],
         guests: []
      })
   })

   it("ends every session and token of the guest; a new invite renews access", async () => {
      const email = "revoked@school.example"
      const guest = await signInGuest(email, "revoke-site")
      const overlay = await overlayTokenFor(guest)
      await signInGuest(email, "revoke-other-site")
      expect(await siteKeys(guest)).toEqual(
         expect.arrayContaining(["revoke-site", "revoke-other-site"])
      )

      const [guestRow] = await context.database.select().from(users).where(eq(users.email, email))
      const revoke = await context.request(
         "DELETE",
         sitePath("revoke-site", `/guests/${guestRow?.id}`),
         { credentials: memberCookie }
      )
      expect(revoke.status).toBe(204)

      for (const as of [guest, overlay]) {
         const me = await context.request("GET", "/api/me", { credentials: as })
         expect(me.status).toBe(401)
      }

      const renewed = await signInGuest(email, "revoke-site")
      expect(await siteKeys(renewed)).toEqual(
         expect.arrayContaining(["revoke-site", "revoke-other-site"])
      )
      const stillRevoked = await context.request("GET", "/api/me", { credentials: overlay })
      expect(stillRevoked.status).toBe(401)
   })

   it("rejects a token issued concurrently with the revocation", async () => {
      const email = "racing@school.example"
      await signInGuest(email, "race-site")
      await signInGuest(email, "race-other-site")
      // The user row as a /connect request read it before the revocation committed.
      const [staleGuest] = await context.database.select().from(users).where(eq(users.email, email))
      if (!staleGuest) throw new Error("Guest missing")

      const revoke = await context.request(
         "DELETE",
         sitePath("race-site", `/guests/${staleGuest.id}`),
         { credentials: memberCookie }
      )
      expect(revoke.status).toBe(204)

      const { secret } = await insertLoginToken(context.database, staleGuest, "Overlay", "overlay")
      const me = await context.request("GET", "/api/me", { credentials: { bearer: secret } })
      expect(me.status).toBe(401)
   })

   it("does not touch members", async () => {
      const response = await context.request(
         "DELETE",
         sitePath(grantedSite, `/guests/${member.id}`),
         { credentials: memberCookie }
      )
      expect(response.status).toBe(404)
      const me = await context.request("GET", "/api/me", { credentials: memberCookie })
      expect(me.status).toBe(200)
   })
})

describe("members", () => {
   it("keep seeing every site and creating tokens", async () => {
      expect(await siteKeys(memberCookie)).toEqual(
         expect.arrayContaining([grantedSite, secretSite])
      )
      const response = await context.request("POST", "/api/tokens", {
         credentials: memberCookie,
         json: { name: "agent" }
      })
      expect(createTokenResponseSchema.parse(await response.json()).secret).toMatch(/^sqk_/)
   })

   it("a guest who later signs in through OIDC becomes a member and loses the guest's credentials", async () => {
      const email = "joins-team@school.example"
      const guestCookie = await signInGuest(email)
      const guestToken = await overlayTokenFor(guestCookie)

      const upgraded = await recordLogin(context.database, { email })
      expect(upgraded.guest).toBe(false)

      for (const as of [guestCookie, guestToken]) {
         const me = await context.request("GET", "/api/me", { credentials: as })
         expect(me.status).toBe(401)
      }
      const memberCookie = {
         cookie: `${SESSION_COOKIE_NAME}=${await createSessionToken(context.config, upgraded)}`
      }
      const me = await context.request("GET", "/api/me", { credentials: memberCookie })
      expect(meResponseSchema.parse(await me.json())).toMatchObject({ guest: false })
      expect(await siteKeys(memberCookie)).toEqual(
         expect.arrayContaining([grantedSite, secretSite])
      )
   })
})
