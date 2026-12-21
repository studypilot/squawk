import { SHOW_LINK } from "../page-key"
import type { LauncherSide, OverlayState } from "../state"
import { h, icon, squawkMark } from "./dom"
import { plural } from "./format"
import { isNarrowViewport } from "./placement"

/** `reload` hides the overlay until the page reloads, `always` until it is shown again. */
export type HideScope = "reload" | "always"

export interface LauncherHandlers {
   togglePanel(): void
   togglePinMode(): void
   setMinimized(minimized: boolean): void
   moveTo(side: LauncherSide): void
   hide(scope: HideScope): void
}

export interface Launcher {
   element: HTMLElement
   render(state: OverlayState): void
   isMenuOpen(): boolean
   /** Closes the menu; false when it was not open. */
   closeMenu(): boolean
}

/** How far the pointer must travel before a press on the launcher becomes a drag. */
const DRAG_THRESHOLD = 6

/** The shortcut that hides and shows the whole overlay, as the platform writes it. */
export const TOGGLE_KEYS = /Mac|iPhone|iPad/.test(navigator.userAgent) ? "⌥⇧S" : "Alt+Shift+S"

/**
 * Floating pill: Squawk mark, the panel button with the count of unread squawks on this page (or
 * of open ones when everything is read) and of unsent drafts, and the pin-mode button. The mark
 * opens a menu to minimize the pill to the mark or hide the whole overlay; minimized, it expands
 * the pill again. On wide screens the pill can be dragged into the other bottom corner.
 */
export function createLauncher(handlers: LauncherHandlers): Launcher {
   const badge = h("span", { class: "badge", hidden: true })
   const draftBadge = h("span", { class: "badge is-draft", hidden: true })
   const markBadge = h("span", { class: "badge is-unread mark-badge", hidden: true })
   const pinButton = h(
      "button",
      { class: "pin-button", type: "button", onclick: () => handlers.togglePinMode() },
      [icon("plus")]
   )
   const panelButton = h(
      "button",
      {
         class: "launcher",
         type: "button",
         title: "Squawks",
         "aria-label": "Squawks",
         onclick: () => handlers.togglePanel()
      },
      [icon("comment"), badge, draftBadge]
   )
   let minimized = false
   const markButton = h(
      "button",
      {
         class: "launcher-mark",
         type: "button",
         "aria-haspopup": "menu",
         onclick: () => {
            if (minimized) handlers.setMinimized(false)
            else showMenu(menuView ? null : "menu")
         }
      },
      [squawkMark(18), markBadge]
   )
   const divider = h("span", { class: "launcher-divider" })
   const pill = h("div", { class: "launcher-pill" }, [markButton, panelButton, divider, pinButton])
   const menu = h("div", { class: "launcher-menu", hidden: true })
   const element = h("div", { class: "launcher-group chrome" }, [menu, pill])

   // ---- menu and the note before hiding ----------------------------------------------------

   let menuView: "menu" | HideScope | null = null

   function menuItem(label: string, run: () => void): HTMLButtonElement {
      return h(
         "button",
         { class: "launcher-menu-item", type: "button", role: "menuitem", onclick: run },
         [label]
      )
   }

   function hideNote(scope: HideScope): HTMLElement[] {
      const until =
         scope === "reload"
            ? "Squawk will be hidden until you reload the page."
            : `Squawk will stay hidden on ${location.host || "this page"}, also after reloading.`
      const showLink = h("code", {}, [`#squawk=${SHOW_LINK}`])
      // Touch devices have neither the shortcut nor a console; the address bar works everywhere.
      const howBack = window.matchMedia?.("(pointer: coarse)").matches
         ? ["To bring it back, open the page with ", showLink, " at the end of the address."]
         : [
              "To bring it back, press ",
              h("kbd", {}, [TOGGLE_KEYS]),
              ", run ",
              h("code", {}, ["Squawk.show()"]),
              " in the console, or open the page with ",
              showLink,
              " at the end of the address."
           ]
      return [
         h("p", { class: "launcher-menu-note" }, [until]),
         h("p", { class: "launcher-menu-note" }, howBack),
         h("div", { class: "launcher-menu-actions" }, [
            h(
               "button",
               { class: "button ghost small", type: "button", onclick: () => showMenu(null) },
               ["Cancel"]
            ),
            h(
               "button",
               {
                  class: "button primary small launcher-hide",
                  type: "button",
                  onclick: () => {
                     showMenu(null)
                     handlers.hide(scope)
                  }
               },
               ["Hide"]
            )
         ])
      ]
   }

   function showMenu(view: typeof menuView): void {
      menuView = view
      menu.hidden = view === null
      menu.setAttribute("role", view === "menu" ? "menu" : "dialog")
      markButton.setAttribute("aria-expanded", String(view !== null))
      if (view === null) return menu.replaceChildren()
      menu.replaceChildren(
         ...(view === "menu"
            ? [
                 menuItem("Minimize", () => {
                    showMenu(null)
                    handlers.setMinimized(true)
                 }),
                 menuItem("Hide until reload", () => showMenu("reload")),
                 menuItem("Hide permanently", () => showMenu("always"))
              ]
            : hideNote(view))
      )
      menu.querySelector<HTMLElement>(view === "menu" ? "button" : ".launcher-hide")?.focus()
   }

   // A press anywhere else closes the menu, like any other menu.
   window.addEventListener(
      "pointerdown",
      event => {
         if (menuView && !event.composedPath().includes(element)) showMenu(null)
      },
      true
   )

   // ---- dragging into the other corner -----------------------------------------------------

   let drag: { pointerId: number; startX: number; moved: boolean } | null = null
   let swallowClick = false

   pill.addEventListener("pointerdown", event => {
      if (event.button !== 0 || isNarrowViewport()) return
      drag = { pointerId: event.pointerId, startX: event.clientX, moved: false }
   })
   pill.addEventListener("pointermove", event => {
      if (!drag || event.pointerId !== drag.pointerId) return
      const offset = event.clientX - drag.startX
      if (!drag.moved && Math.abs(offset) < DRAG_THRESHOLD) return
      if (!drag.moved) {
         drag.moved = true
         element.classList.add("is-dragging")
         // Keeps the moves coming when the pointer leaves the pill; throws for a stale pointer.
         try {
            pill.setPointerCapture(event.pointerId)
         } catch {
            // The drag still works while the pointer stays over the pill.
         }
         showMenu(null)
      }
      element.style.translate = `${offset}px 0`
   })
   function endDrag(event: PointerEvent): void {
      if (!drag || event.pointerId !== drag.pointerId) return
      const { moved } = drag
      drag = null
      if (!moved) return
      element.classList.remove("is-dragging")
      element.style.translate = ""
      // The press ended a drag, not a click on the button under it.
      swallowClick = true
      setTimeout(() => (swallowClick = false), 0)
      if (event.type === "pointerup") {
         handlers.moveTo(event.clientX < window.innerWidth / 2 ? "left" : "right")
      }
   }
   pill.addEventListener("pointerup", endDrag)
   pill.addEventListener("pointercancel", endDrag)
   pill.addEventListener(
      "click",
      event => {
         if (!swallowClick) return
         swallowClick = false
         event.stopPropagation()
         event.preventDefault()
      },
      true
   )

   return {
      element,
      isMenuOpen: () => menuView !== null,
      closeMenu() {
         if (!menuView) return false
         showMenu(null)
         markButton.focus()
         return true
      },
      render(state) {
         const pinning = state.mode === "pin"
         // Pin mode needs its cancel button, so it shows the whole pill.
         minimized = state.launcher.minimized && !pinning
         element.hidden = state.panel !== "closed" || state.mode === "busy"
         if (menuView && (element.hidden || pinning || state.hidden)) showMenu(null)
         element.classList.toggle("is-pin", pinning)
         element.classList.toggle("is-left", state.launcher.side === "left")
         element.classList.toggle("is-minimized", minimized)
         panelButton.hidden = minimized
         divider.hidden = minimized
         pinButton.hidden = minimized
         const markLabel = minimized ? "Show Squawk" : "Squawk menu"
         markButton.title = markLabel
         markButton.setAttribute("aria-label", markLabel)
         pinButton.replaceChildren(icon(pinning ? "close" : "plus"))
         const pinLabel = pinning ? "Cancel pinning" : "New squawk (C)"
         pinButton.title = pinLabel
         pinButton.setAttribute("aria-label", pinLabel)
         const onPage = state.squawks.filter(squawk => squawk.page === state.pageKey)
         const openCount = onPage.filter(squawk => squawk.status === "open").length
         const unreadCount = onPage.filter(squawk => squawk.unread).length
         const badgeCount = unreadCount > 0 ? unreadCount : openCount
         badge.hidden = badgeCount === 0
         badge.classList.toggle("is-unread", unreadCount > 0)
         badge.textContent = badgeCount > 99 ? "99+" : String(badgeCount)
         // Minimized, only news to read shows: a reply must not go unnoticed.
         markBadge.hidden = !minimized || unreadCount === 0
         markBadge.textContent = unreadCount > 99 ? "99+" : String(unreadCount)
         const draftCount = state.drafts.length
         draftBadge.hidden = draftCount === 0
         draftBadge.textContent = draftCount > 99 ? "99+" : String(draftCount)
         const counts = [
            unreadCount > 0 && `${unreadCount} unread`,
            openCount > 0 && `${openCount} open`
         ]
            .filter(Boolean)
            .join(" · ")
         const drafts = draftCount > 0 && `${plural(draftCount, "draft")} not sent`
         const title = [counts || "Squawks", drafts].filter(Boolean).join(", ")
         const label = ["Squawks", counts && `${counts} on this page`, drafts]
            .filter(Boolean)
            .join(", ")
         panelButton.title = title
         panelButton.setAttribute("aria-label", label)
      }
   }
}
