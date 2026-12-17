import { createInviteInputSchema, INVITE_TTL_DAYS } from "@squawk/shared"
import { useState } from "react"
import type { FormEvent } from "react"
import { createInvite, listSiteGuests, revokeGuest, revokeInvite } from "../api/client"
import { useQuery } from "../api/hooks"
import { Author } from "./author"
import { ErrorNotice } from "./notice"
import { RelativeTime } from "./relative-time"
import { RevokeButton } from "./revoke-button"
import { useToast } from "./toast"
import { TokenSecret } from "./token-secret"

/**
 * Members invite people without an account to review this one site: the server makes a
 * single-use link, the member sends it. Lists pending invites and guests, both revocable.
 */
export function GuestsPanel({ siteKey }: { siteKey: string }) {
   const guests = useQuery(`guests\n${siteKey}`, () => listSiteGuests(siteKey))
   const showToast = useToast()

   async function revoke(action: () => Promise<void>, done: string) {
      try {
         await action()
         showToast(done)
         guests.reload()
      } catch (caught) {
         showToast(caught instanceof Error ? caught.message : "Revoking failed.")
      }
   }

   const invites = guests.data?.invites ?? []
   const people = guests.data?.guests ?? []

   return (
      <section className="card guests-card" aria-labelledby="guests-title">
         <h2 className="card-title" id="guests-title">
            Guests
         </h2>
         <p className="card-hint">
            Invite someone without an account to review this site and nothing else. Guests see only
            the squawks they write and the replies to them, not the team's own. The link works once
            and for {INVITE_TTL_DAYS} days; send it yourself.
         </p>
         <InviteForm siteKey={siteKey} onCreated={guests.reload} />
         {guests.error !== undefined && <ErrorNotice error={guests.error} />}
         {(invites.length > 0 || people.length > 0) && (
            <ul className="guests-list">
               {people.map(guest => (
                  <li key={guest.user.id} className="guests-row">
                     <Author author={guest.user} showAvatar />
                     <span className="text-2">
                        guest since <RelativeTime value={guest.grantedAt} />
                     </span>
                     <RevokeButton
                        name={guest.user.email}
                        onRevoke={() =>
                           revoke(
                              () => revokeGuest(siteKey, guest.user.id),
                              `Revoked ${guest.user.email}`
                           )
                        }
                     />
                  </li>
               ))}
               {invites.map(invite => (
                  <li key={invite.id} className="guests-row">
                     <span>{invite.email}</span>
                     <span className="text-2">
                        invited, link expires <RelativeTime value={invite.expiresAt} />
                     </span>
                     <RevokeButton
                        name={`invite for ${invite.email}`}
                        onRevoke={() =>
                           revoke(
                              () => revokeInvite(siteKey, invite.id),
                              `Revoked the invite for ${invite.email}`
                           )
                        }
                     />
                  </li>
               ))}
            </ul>
         )}
      </section>
   )
}

function InviteForm({ siteKey, onCreated }: { siteKey: string; onCreated: () => void }) {
   const [email, setEmail] = useState("")
   const [error, setError] = useState<string | null>(null)
   const [creating, setCreating] = useState(false)
   const [link, setLink] = useState<string | null>(null)

   async function submit(event: FormEvent) {
      event.preventDefault()
      const parsed = createInviteInputSchema.safeParse({ email: email.trim() })
      if (!parsed.success) {
         setError("Enter an email address.")
         return
      }
      setCreating(true)
      setError(null)
      try {
         const response = await createInvite(siteKey, parsed.data.email)
         setLink(response.url)
         setEmail("")
         onCreated()
      } catch (caught) {
         setError(caught instanceof Error ? caught.message : "Creating the invite failed.")
      } finally {
         setCreating(false)
      }
   }

   return (
      <>
         {link !== null && (
            <TokenSecret
               secret={link}
               onDismiss={() => setLink(null)}
               title="Invite link created"
               label="Invite link"
               copyLabel="Copy invite link"
               warning="Copy the link now and send it to the guest. It will not be shown again."
            />
         )}
         <form className="form-grid" onSubmit={submit}>
            <label className="field">
               <span className="field-label">Email</span>
               <input
                  className="input"
                  type="email"
                  value={email}
                  required
                  placeholder="reviewer@partner.example"
                  onChange={event => setEmail(event.target.value)}
               />
            </label>
            <div className="form-actions">
               <button type="submit" className="button button-primary" disabled={creating}>
                  Create invite link
               </button>
            </div>
            {error !== null && (
               <p className="error-text" role="alert">
                  {error}
               </p>
            )}
         </form>
      </>
   )
}
