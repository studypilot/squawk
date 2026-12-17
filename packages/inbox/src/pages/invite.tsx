import { useState } from "react"
import type { ReactNode } from "react"
import { SquawkMark } from "../assets/squawk-mark"
import { browserLocation, redeemInvite } from "../api/client"
import { AlertIcon } from "../components/icons"
import { siteLink } from "../lib/links"

type InviteState = { step: "ready" } | { step: "accepting" } | { step: "error"; message: string }

/**
 * `/invite#<secret>`, the link a member sends to a guest. Accepting is a button press rather than
 * a page load, so link previews and mail scanners that open the link do not use it up.
 */
export function InvitePage() {
   const [secret] = useState(() => window.location.hash.replace(/^#/, ""))
   const [state, setState] = useState<InviteState>({ step: "ready" })

   async function accept(): Promise<void> {
      setState({ step: "accepting" })
      try {
         const { siteKey } = await redeemInvite(secret)
         // A full page load, so the inbox starts over with the guest session.
         browserLocation.navigate(siteLink(siteKey))
      } catch (error) {
         setState({
            step: "error",
            message: error instanceof Error ? error.message : "The request failed."
         })
      }
   }

   if (secret === "") {
      return (
         <InviteFrame>
            <InviteError message="This invite link is incomplete. Copy the whole link from the message you got." />
         </InviteFrame>
      )
   }
   if (state.step === "error") {
      return (
         <InviteFrame>
            <InviteError message={state.message} />
         </InviteFrame>
      )
   }
   return (
      <InviteFrame>
         <section className="card device-card" aria-labelledby="invite-title">
            <SquawkMark size={28} className="device-mark" />
            <h1 className="device-title" id="invite-title">
               You are invited to review
            </h1>
            <p className="text-2 device-intro">
               Accept to sign in to Squawk as a guest. You can leave comments on the site you were
               invited to and will see the replies to them. The link works once.
            </p>
            <div className="button-row">
               <button
                  type="button"
                  className="button button-primary button-large"
                  disabled={state.step === "accepting"}
                  onClick={() => void accept()}
               >
                  Accept invite
               </button>
            </div>
         </section>
      </InviteFrame>
   )
}

function InviteError({ message }: { message: string }) {
   return (
      <section className="card device-card device-card-done">
         <span className="device-result">
            <AlertIcon size={22} />
         </span>
         <h1 className="device-title">Cannot use this invite</h1>
         <p className="text-2" role="alert">
            {message}
         </p>
         <p className="text-3">Ask the person who invited you for a new link.</p>
      </section>
   )
}

function InviteFrame({ children }: { children: ReactNode }) {
   return <main className="connect-page">{children}</main>
}
