import type { Context } from "hono"
import { deleteCookie, getCookie, setCookie } from "hono/cookie"
import { sign, verify } from "hono/jwt"
import type { Config } from "../config"
import { isUuid } from "../uuid"

export const SESSION_COOKIE_NAME = "squawk_session"
const SESSION_TTL_SECONDS = 12 * 60 * 60

export function isSecureOrigin(config: Config): boolean {
   return config.publicUrl.startsWith("https://")
}

export interface SessionUser {
   id: string
   email: string
   sessionVersion: number
}

export interface Session {
   userId: string
   /** Must equal `users.session_version`; raising that ends the session. 0 for older cookies. */
   version: number
}

/**
 * Signs the stateless session: an HS256 JWT with the user id, email and session version, valid
 * for 12 hours.
 */
export async function createSessionToken(config: Config, user: SessionUser): Promise<string> {
   const issuedAt = Math.floor(Date.now() / 1000)
   return sign(
      {
         sub: user.id,
         email: user.email,
         ver: user.sessionVersion,
         iat: issuedAt,
         exp: issuedAt + SESSION_TTL_SECONDS
      },
      config.sessionSecret,
      "HS256"
   )
}

export async function setSessionCookie(
   c: Context,
   config: Config,
   user: SessionUser
): Promise<void> {
   setCookie(c, SESSION_COOKIE_NAME, await createSessionToken(config, user), {
      httpOnly: true,
      sameSite: "Lax",
      secure: isSecureOrigin(config),
      path: "/",
      maxAge: SESSION_TTL_SECONDS
   })
}

export function clearSessionCookie(c: Context, config: Config): void {
   deleteCookie(c, SESSION_COOKIE_NAME, { path: "/", secure: isSecureOrigin(config) })
}

/** Returns the session of a valid cookie, or null for a missing, forged or expired one. */
export async function readSession(c: Context, config: Config): Promise<Session | null> {
   const token = getCookie(c, SESSION_COOKIE_NAME)
   if (!token) return null
   try {
      const payload = await verify(token, config.sessionSecret, "HS256")
      if (typeof payload.sub !== "string" || !isUuid(payload.sub)) return null
      const version = typeof payload.ver === "number" ? payload.ver : 0
      return { userId: payload.sub, version }
   } catch {
      return null
   }
}
