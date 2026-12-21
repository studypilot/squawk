import type { LauncherSide } from "./state"

/** What the reviewer chose; `side` only once they dragged the launcher. */
export interface OverlayPrefs {
   side?: LauncherSide
   minimized?: boolean
   /** Hidden until shown again, also across reloads. */
   hidden?: boolean
}

/** In the page origin's storage, next to the token; the choice holds for every site there. */
const PREFS_KEY = "squawk:overlay"

/** localStorage can throw (blocked storage, sandboxed frames); the overlay then just forgets. */
export function readOverlayPrefs(): OverlayPrefs {
   try {
      const stored: unknown = JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}")
      if (!stored || typeof stored !== "object") return {}
      const { side, minimized, hidden } = stored as Record<string, unknown>
      return {
         ...(side === "left" || side === "right" ? { side } : {}),
         ...(typeof minimized === "boolean" ? { minimized } : {}),
         ...(hidden === true ? { hidden } : {})
      }
   } catch {
      return {}
   }
}

/** Merges into the stored choices; `undefined` removes one. */
export function writeOverlayPrefs(patch: OverlayPrefs): void {
   try {
      localStorage.setItem(PREFS_KEY, JSON.stringify({ ...readOverlayPrefs(), ...patch }))
   } catch {
      return
   }
}
