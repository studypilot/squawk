import { useState } from "react"

/** "Revoke" that asks "Revoke? Yes / No" inline before it calls `onRevoke`. */
export function RevokeButton({ name, onRevoke }: { name: string; onRevoke: () => Promise<void> }) {
   const [confirming, setConfirming] = useState(false)
   const [revoking, setRevoking] = useState(false)

   async function revoke() {
      setRevoking(true)
      try {
         await onRevoke()
      } finally {
         setRevoking(false)
         setConfirming(false)
      }
   }

   if (confirming) {
      return (
         <span className="inline-confirm" role="group" aria-label={`Revoke ${name}?`}>
            <span className="inline-confirm-question">Revoke?</span>
            <button
               type="button"
               className="button button-danger button-small"
               disabled={revoking}
               onClick={() => void revoke()}
            >
               Yes
            </button>
            <button
               type="button"
               className="button button-ghost button-small"
               disabled={revoking}
               onClick={() => setConfirming(false)}
            >
               No
            </button>
         </span>
      )
   }

   return (
      <button
         type="button"
         className="button button-ghost button-small button-danger-text"
         aria-label={`Revoke ${name}`}
         onClick={() => setConfirming(true)}
      >
         Revoke
      </button>
   )
}
