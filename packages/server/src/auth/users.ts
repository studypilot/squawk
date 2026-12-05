import { and, eq, isNull, sql } from "drizzle-orm"
import type { Database } from "../db/index"
import { tokens, users, type UserRow } from "../db/schema"

interface UserProfile {
   email: string
   name?: string | null
   avatarUrl?: string | null
}

/**
 * Creates the user or refreshes name and picture from the identity provider. Passing the OIDC
 * checks makes a former guest a member; whatever the guest held (cookies, overlay tokens) may
 * have come from someone else's hands via the invite link, so it all ends here, before the new
 * session is issued.
 */
export async function recordLogin(database: Database, profile: UserProfile): Promise<UserRow> {
   const values = {
      email: profile.email.toLowerCase(),
      name: profile.name ?? null,
      avatarUrl: profile.avatarUrl ?? null,
      lastLoginAt: new Date()
   }
   return database.transaction(async transaction => {
      const [previous] = await transaction
         .select({ guest: users.guest })
         .from(users)
         .where(eq(users.email, values.email))
      const [user] = await transaction
         .insert(users)
         .values(values)
         .onConflictDoUpdate({
            target: users.email,
            set: {
               name: values.name,
               avatarUrl: values.avatarUrl,
               lastLoginAt: values.lastLoginAt,
               guest: false
            }
         })
         .returning()
      if (!user) throw new Error("User upsert returned no row")
      if (!previous?.guest) return user

      await transaction
         .update(tokens)
         .set({ revokedAt: values.lastLoginAt })
         .where(and(eq(tokens.createdByUserId, user.id), isNull(tokens.revokedAt)))
      const [member] = await transaction
         .update(users)
         .set({ sessionVersion: sql`${users.sessionVersion} + 1` })
         .where(eq(users.id, user.id))
         .returning()
      if (!member) throw new Error("User update returned no row")
      return member
   })
}

/** Finds or creates a user by email without touching an existing profile. */
export async function ensureUser(database: Database, email: string): Promise<UserRow> {
   const normalizedEmail = email.toLowerCase()
   await database.insert(users).values({ email: normalizedEmail }).onConflictDoNothing()
   const [user] = await database.select().from(users).where(eq(users.email, normalizedEmail))
   if (!user) throw new Error("User insert returned no row")
   return user
}

export async function findUserById(database: Database, id: string): Promise<UserRow | null> {
   const [user] = await database.select().from(users).where(eq(users.id, id))
   return user ?? null
}
