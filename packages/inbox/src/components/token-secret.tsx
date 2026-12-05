import { CopyButton } from "./copy-button"
import { AlertIcon } from "./icons"

/** A secret shown once, with a copy button: a new token or an invite link. */
export function TokenSecret({
   secret,
   onDismiss,
   title = "Token created",
   label = "New token",
   copyLabel = "Copy token",
   warning = "Copy this token now. It will not be shown again."
}: {
   secret: string
   onDismiss: () => void
   title?: string
   label?: string
   copyLabel?: string
   warning?: string
}) {
   return (
      <section className="token-secret" aria-labelledby="token-secret-title">
         <h3 id="token-secret-title">{title}</h3>
         <div className="token-secret-row">
            <input
               className="input mono token-secret-input"
               readOnly
               value={secret}
               aria-label={label}
               onFocus={event => event.currentTarget.select()}
            />
            <CopyButton text={secret} label={copyLabel} className="button button-primary">
               Copy
            </CopyButton>
         </div>
         <p className="token-secret-warning">
            <AlertIcon size={14} />
            <span>{warning}</span>
         </p>
         <button type="button" className="button button-secondary button-small" onClick={onDismiss}>
            Done
         </button>
      </section>
   )
}
