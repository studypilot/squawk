import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Squawk } from "@squawk/shared"
import { version } from "../package.json"
import type { SquawkApi } from "./app"
import {
   ADA,
   ADAS_AGENT,
   DRAFT_ID,
   SQUAWK_ID,
   TOKEN_ID,
   draftFixture,
   squawkFixture
} from "./test-fixtures"

const SERVER = "http://localhost:3000"

function jsonResponse(body: unknown, status = 200): Response {
   return new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" }
   })
}

function shadow(): ShadowRoot {
   const root = document.getElementById("squawk-root")?.shadowRoot
   if (!root) throw new Error("overlay not mounted")
   return root
}

function text(selector: string): string {
   return shadow().querySelector(selector)?.textContent ?? ""
}

function click(selector: string): void {
   const element = shadow().querySelector<HTMLElement>(selector)
   if (!element) throw new Error(`${selector} not rendered`)
   element.click()
}

function press(key: string, target: EventTarget = window, init: KeyboardEventInit = {}): void {
   target.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, composed: true, ...init })
   )
}

/** Requests the overlay made, as `METHOD path` plus the parsed JSON body. */
function requests(): { call: string; body: unknown }[] {
   return fetchMock.mock.calls.map(([input, init]) => ({
      call: `${init?.method ?? "GET"} ${String(input).replace(`${SERVER}/api`, "")}`,
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined
   }))
}

async function boot(
   queue: unknown[][] = [],
   attributes: Record<string, string> = {}
): Promise<SquawkApi> {
   const script = document.createElement("script")
   script.dataset.server = SERVER
   script.dataset.site = "feature/foo"
   Object.assign(script.dataset, attributes)
   document.head.append(script)
   window.Squawk = { q: queue as [string, ...unknown[]][] }
   vi.resetModules()
   await import("./main")
   await vi.advanceTimersByTimeAsync(0)
   return window.Squawk as SquawkApi
}

/**
 * Every test boots a fresh overlay, and the overlay has no teardown. Its window and document
 * element listeners and DOM observer are recorded here and removed after the test, so an earlier
 * overlay neither reacts to the next test's events nor re-mounts its host when that test
 * advances the clock.
 */
const leftovers: (() => void)[] = []

function trackOverlaySideEffects(): void {
   for (const target of [window, document.documentElement] as EventTarget[]) {
      const addListener = target.addEventListener.bind(target)
      vi.spyOn(target, "addEventListener").mockImplementation((type, listener, options) => {
         addListener(type, listener, options)
         leftovers.push(() => target.removeEventListener(type, listener, options))
      })
   }
   const NativeObserver = MutationObserver
   vi.stubGlobal(
      "MutationObserver",
      class extends NativeObserver {
         constructor(callback: MutationCallback) {
            super(callback)
            leftovers.push(() => this.disconnect())
         }
      }
   )
}

let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>
let drafts: Squawk[]
let listed: Squawk

beforeEach(() => {
   vi.useFakeTimers()
   trackOverlaySideEffects()
   drafts = []
   listed = squawkFixture()
   fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input)
      const method = init?.method ?? "GET"
      if (url.includes("/api/squawks?") && url.includes("status=draft")) {
         return jsonResponse({ items: drafts, nextCursor: null })
      }
      if (url.includes("/api/squawks?")) {
         return jsonResponse({ items: [listed], nextCursor: null })
      }
      if (url.endsWith("/api/me")) {
         return jsonResponse({
            principal: ADA,
            token: { id: TOKEN_ID, name: "Overlay", kind: "login", siteKey: null }
         })
      }
      if (url.endsWith("/api/squawks/submit")) {
         return jsonResponse({ items: drafts.map(draft => ({ ...draft, status: "open" })) })
      }
      if (url.endsWith(`/api/squawks/${DRAFT_ID}`) && method === "DELETE") {
         return new Response(null, { status: 204 })
      }
      if (url.endsWith(`/api/squawks/${DRAFT_ID}`) && method === "PATCH") {
         const body = JSON.parse(String(init?.body)) as { body: string }
         return jsonResponse(draftFixture({ body: body.body }))
      }
      if (url.endsWith(`/api/squawks/${SQUAWK_ID}`) && method === "PATCH") {
         const body = JSON.parse(String(init?.body)) as { status: "open" | "resolved" }
         return jsonResponse(squawkFixture({ status: body.status }))
      }
      if (url.endsWith(`/api/squawks/${SQUAWK_ID}/read`)) {
         listed = { ...listed, unread: method === "DELETE" }
         return new Response(null, { status: 204 })
      }
      if (url.endsWith(`/api/squawks/${SQUAWK_ID}/working`) && method === "DELETE") {
         listed = { ...listed, working: null }
         return new Response(null, { status: 204 })
      }
      if (url.endsWith(`/api/squawks/${SQUAWK_ID}`)) {
         return jsonResponse({ ...listed, comments: [] })
      }
      return jsonResponse({ error: { code: "not_found", message: "Not found" } }, 404)
   })
   vi.stubGlobal("fetch", fetchMock)
   localStorage.setItem(`squawk:${SERVER}:token`, "sqk_secret")
})

afterEach(() => {
   for (const cleanUp of leftovers.splice(0)) cleanUp()
   vi.restoreAllMocks()
   document.getElementById("squawk-root")?.remove()
   document.head.innerHTML = ""
   localStorage.clear()
   delete window.Squawk
   vi.unstubAllGlobals()
   vi.useRealTimers()
   history.replaceState(null, "", "/")
})

describe("overlay bootstrap", () => {
   it("mounts on the document element, drains the queue and shows the badge", async () => {
      const squawk = await boot([["setPage", "/"]])

      expect(squawk.version).toBe(version)
      expect(document.getElementById("squawk-root")?.parentElement).toBe(document.documentElement)
      expect(String(fetchMock.mock.calls[0]?.[0])).toContain("site=feature%2Ffoo")
      expect(text(".launcher .badge")).toBe("1")
   })

   it("lists squawks and opens a thread", async () => {
      const squawk = await boot()
      squawk.open()
      await vi.advanceTimersByTimeAsync(0)

      expect(text(".site")).toBe("feature/foo")
      expect(text(".item")).toContain("#12")
      expect(text(".item")).toContain("Button is misaligned")

      shadow().querySelector<HTMLButtonElement>(".item")?.click()
      await vi.advanceTimersByTimeAsync(0)
      expect(text(".thread-title")).toBe("#12")
      expect(text(".message-body")).toBe("Button is misaligned")
   })

   it("opens the thread from a deep link in the hash", async () => {
      history.replaceState(null, "", `/#route?{"a":1}&squawk=${SQUAWK_ID}`)
      await boot()
      expect(text(".thread-title")).toBe("#12")
   })

   it("drops the token and shows sign-in after a 401", async () => {
      fetchMock.mockImplementation(async () =>
         jsonResponse({ error: { code: "unauthorized", message: "Revoked" } }, 401)
      )
      const squawk = await boot()
      squawk.open()
      await vi.advanceTimersByTimeAsync(0)

      expect(localStorage.getItem(`squawk:${SERVER}:token`)).toBeNull()
      expect(text(".sign-in")).toContain("Sign in")
   })

   it("pings the extension again once the window has loaded", async () => {
      const posted = vi.spyOn(window, "postMessage").mockImplementation(() => undefined)
      const pings = () => posted.mock.calls.filter(([message]) => message.type === "ext:ping")
      Object.defineProperty(document, "readyState", { value: "interactive", configurable: true })
      try {
         await boot()
         expect(pings()).toHaveLength(1)
         window.dispatchEvent(new Event("load"))
         expect(pings()).toHaveLength(2)
         window.dispatchEvent(new Event("load"))
         expect(pings()).toHaveLength(2)
      } finally {
         Object.defineProperty(document, "readyState", { value: "complete", configurable: true })
      }
   })

   it("follows client-side navigation for the page key", async () => {
      const squawk = await boot()
      squawk.open()
      history.pushState(null, "", "/other?x=1")
      await vi.advanceTimersByTimeAsync(0)
      expect(text(".group-title")).toBe("/1")

      squawk.setPage("/")
      history.pushState(null, "", "/third")
      await vi.advanceTimersByTimeAsync(0)
      expect(text(".group-title")).toBe("This page1")
   })
})

describe("review drafts", () => {
   async function bootWithDraft(): Promise<SquawkApi> {
      drafts = [draftFixture()]
      const squawk = await boot()
      squawk.open()
      await vi.advanceTimersByTimeAsync(0)
      return squawk
   }

   it("shows own drafts in the review block and on the launcher", async () => {
      await bootWithDraft()

      expect(text(".review-head")).toContain("Your review")
      expect(text(".review-head")).toContain("1 draft")
      expect(text(".draft")).toContain("Spacing feels off")
      expect(text(".submit-review")).toBe("Submit review (1)")
      expect(text(".badge.is-draft")).toBe("1")
      // Drafts never show up in the Open list or its count.
      expect(text(".segment.is-selected .count")).toBe("1")
      expect(shadow().querySelectorAll(".item")).toHaveLength(1)
   })

   it("edits a draft inline and saves it with Enter", async () => {
      await bootWithDraft()

      click(".draft-body")
      const textarea = shadow().querySelector<HTMLTextAreaElement>(".draft.is-editing textarea")
      if (!textarea) throw new Error("editor not open")
      expect(textarea.value).toBe("Spacing feels off")
      textarea.value = "Spacing is 4px off"
      press("Enter", textarea)
      await vi.advanceTimersByTimeAsync(0)

      expect(requests()).toContainEqual({
         call: `PATCH /squawks/${DRAFT_ID}`,
         body: { body: "Spacing is 4px off" }
      })
      expect(shadow().querySelector(".draft.is-editing")).toBeNull()
      expect(text(".draft")).toContain("Spacing is 4px off")
   })

   it("leaves the draft editor with Escape and keeps the panel open", async () => {
      await bootWithDraft()

      click(".draft-body")
      const textarea = shadow().querySelector<HTMLTextAreaElement>(".draft.is-editing textarea")
      if (!textarea) throw new Error("editor not open")
      textarea.value = ""
      press("Escape", textarea)

      expect(shadow().querySelector(".draft.is-editing")).toBeNull()
      expect(shadow().querySelector(".panel")?.classList.contains("is-open")).toBe(true)
   })

   it("deletes a draft after confirming", async () => {
      await bootWithDraft()

      click(".draft .delete")
      expect(requests().some(request => request.call.startsWith("DELETE"))).toBe(false)
      expect(text(".draft .delete")).toBe("Delete")
      click(".draft .delete")
      await vi.advanceTimersByTimeAsync(0)

      expect(requests()).toContainEqual({ call: `DELETE /squawks/${DRAFT_ID}`, body: undefined })
      expect(shadow().querySelector(".review")).toBeNull()
   })

   it("submits the review and moves the drafts into the list", async () => {
      await bootWithDraft()

      click(".submit-review")
      await vi.advanceTimersByTimeAsync(0)

      expect(requests()).toContainEqual({
         call: "POST /squawks/submit",
         body: { ids: [DRAFT_ID] }
      })
      expect(shadow().querySelector(".review")).toBeNull()
      expect(text(".toast")).toBe("1 squawk sent")
      expect(shadow().querySelectorAll(".item")).toHaveLength(2)
      expect(shadow().querySelector(".badge.is-draft")?.hasAttribute("hidden")).toBe(true)
   })
})

describe("keyboard shortcuts", () => {
   it("steps through squawks with j/k, resolves with r and undoes it", async () => {
      await boot()

      press("j")
      await vi.advanceTimersByTimeAsync(0)
      expect(text(".thread-title")).toBe("#12")

      press("r")
      await vi.advanceTimersByTimeAsync(0)
      expect(requests()).toContainEqual({
         call: `PATCH /squawks/${SQUAWK_ID}`,
         body: { status: "resolved" }
      })
      expect(text(".toast")).toContain("Squawk #12 resolved")

      click(".toast-action")
      await vi.advanceTimersByTimeAsync(0)
      expect(requests()).toContainEqual({
         call: `PATCH /squawks/${SQUAWK_ID}`,
         body: { status: "open" }
      })
   })

   it("closes the thread, then the panel with Escape", async () => {
      await boot()
      press("j")
      await vi.advanceTimersByTimeAsync(0)
      expect(shadow().querySelector(".thread")).not.toBeNull()

      press("Escape")
      expect(shadow().querySelector(".thread")).toBeNull()
      expect(shadow().querySelector(".panel")?.classList.contains("is-open")).toBe(true)

      press("Escape")
      expect(shadow().querySelector(".panel")?.classList.contains("is-open")).toBe(false)
   })

   it("starts pin mode with c, but not while typing in the page", async () => {
      await boot()
      const input = document.createElement("input")
      document.body.append(input)
      try {
         press("c", input)
         expect(shadow().querySelector(".pin-mode")?.hasAttribute("hidden")).toBe(true)

         press("c")
         expect(shadow().querySelector(".pin-mode")?.hasAttribute("hidden")).toBe(false)
         press("Escape")
         expect(shadow().querySelector(".pin-mode")?.hasAttribute("hidden")).toBe(true)
      } finally {
         input.remove()
      }
   })

   it("signs out, revoking the overlay token", async () => {
      const squawk = await boot()
      squawk.open()
      await vi.advanceTimersByTimeAsync(0)
      expect(text(".account")).toContain("Ada Lovelace")

      click(".panel-footer .text-button")
      await vi.advanceTimersByTimeAsync(0)

      expect(requests()).toContainEqual({ call: `DELETE /tokens/${TOKEN_ID}`, body: undefined })
      expect(localStorage.getItem(`squawk:${SERVER}:token`)).toBeNull()
      expect(text(".sign-in")).toContain("Sign in")
   })
})

describe("over a modal dialog of the page", () => {
   /**
    * What reaches listeners on the page's document, where modal dialogs watch for the outside,
    * and whether it was marked handled at that moment.
    */
   function listenOnDocument(
      types: string[],
      capture = false
   ): { type: string; defaultPrevented: boolean }[] {
      const seen: { type: string; defaultPrevented: boolean }[] = []
      const record = (event: Event): void => {
         seen.push({ type: event.type, defaultPrevented: event.defaultPrevented })
      }
      for (const type of types) {
         document.addEventListener(type, record, capture)
         leftovers.push(() => document.removeEventListener(type, record, capture))
      }
      return seen
   }

   it("keeps pointer, focus, key and wheel events inside the overlay from the page", async () => {
      await boot()
      const types = ["pointerdown", "mousedown", "click", "focusin", "keydown", "wheel"]
      const seen = listenOnDocument(types)
      const launcher = shadow().querySelector(".launcher")
      if (!launcher) throw new Error("launcher not rendered")

      for (const type of types) {
         launcher.dispatchEvent(new Event(type, { bubbles: true, composed: true }))
      }
      expect(seen.map(event => event.type)).toEqual([])

      // The page still hears its own events.
      document.body.dispatchEvent(new Event("pointerdown", { bubbles: true, composed: true }))
      expect(seen.map(event => event.type)).toEqual(["pointerdown"])
   })

   it("hides focus moving into the overlay from a focus trap, not from the element", async () => {
      await boot()
      const seen = listenOnDocument(["focusout"])
      const field = document.createElement("input")
      document.body.append(field)
      const ownBlur = vi.fn()
      field.addEventListener("focusout", ownBlur)
      try {
         const into = shadow().querySelector(".launcher")
         field.dispatchEvent(
            new FocusEvent("focusout", { bubbles: true, composed: true, relatedTarget: into })
         )
         expect(ownBlur).toHaveBeenCalledOnce()
         expect(seen).toHaveLength(0)

         field.dispatchEvent(
            new FocusEvent("focusout", { bubbles: true, composed: true, relatedTarget: null })
         )
         expect(seen).toHaveLength(1)
      } finally {
         field.remove()
      }
   })

   it("marks an Escape it uses as handled before the page's capture listeners", async () => {
      const squawk = await boot()
      const seen = listenOnDocument(["keydown"], true)
      squawk.open()
      await vi.advanceTimersByTimeAsync(0)

      press("Escape", document.body, { cancelable: true })
      expect(seen.map(event => event.defaultPrevented)).toEqual([true])
      expect(shadow().querySelector(".panel")?.classList.contains("is-open")).toBe(false)

      // With nothing of the overlay open, Escape is the page's.
      press("Escape", document.body, { cancelable: true })
      expect(seen.map(event => event.defaultPrevented)).toEqual([true, false])
   })

   it("leaves Escape in the page's own fields to the page", async () => {
      const squawk = await boot()
      const seen = listenOnDocument(["keydown"], true)
      squawk.open()
      await vi.advanceTimersByTimeAsync(0)
      const field = document.createElement("input")
      document.body.append(field)
      try {
         press("Escape", field, { cancelable: true })
         expect(seen.map(event => event.defaultPrevented)).toEqual([false])
         expect(shadow().querySelector(".panel")?.classList.contains("is-open")).toBe(true)
      } finally {
         field.remove()
      }
   })
})

describe("unread and working", () => {
   function badge(): HTMLElement | null {
      return shadow().querySelector<HTMLElement>(".launcher .badge:not(.is-draft)")
   }

   it("counts unread squawks on the launcher before open ones", async () => {
      listed = squawkFixture({ unread: true })
      await boot()
      expect(badge()?.textContent).toBe("1")
      expect(badge()?.classList.contains("is-unread")).toBe(true)
      expect(shadow().querySelector(".launcher")?.getAttribute("title")).toBe("1 unread · 1 open")
   })

   it("shows the open count quietly when everything is read", async () => {
      await boot()
      expect(badge()?.textContent).toBe("1")
      expect(badge()?.classList.contains("is-unread")).toBe(false)
      expect(shadow().querySelector(".launcher")?.getAttribute("title")).toBe("1 open")
   })

   it("marks a thread read when it opens and unread again with u", async () => {
      listed = squawkFixture({ unread: true })
      const squawk = await boot()
      squawk.open()
      await vi.advanceTimersByTimeAsync(0)
      expect(shadow().querySelector(".item.is-unread")).not.toBeNull()

      click(".item")
      await vi.advanceTimersByTimeAsync(0)
      expect(requests()).toContainEqual({ call: `PUT /squawks/${SQUAWK_ID}/read`, body: undefined })
      expect(shadow().querySelector(".item.is-unread")).toBeNull()

      press("u")
      await vi.advanceTimersByTimeAsync(0)
      expect(requests()).toContainEqual({
         call: `DELETE /squawks/${SQUAWK_ID}/read`,
         body: undefined
      })
      expect(shadow().querySelector(".thread")).toBeNull()
      expect(shadow().querySelector(".item.is-unread")).not.toBeNull()

      // Polling keeps the server's state; the thread stays unread until it is opened again.
      await vi.advanceTimersByTimeAsync(5_000)
      expect(shadow().querySelector(".item.is-unread")).not.toBeNull()
   })

   it("does not mark read squawks read again", async () => {
      await boot()
      press("j")
      await vi.advanceTimersByTimeAsync(0)
      expect(requests().some(request => request.call.endsWith("/read"))).toBe(false)
   })

   it("marks unread from the thread header", async () => {
      await boot()
      press("j")
      await vi.advanceTimersByTimeAsync(0)
      click('.thread [aria-label="Mark as unread (U)"]')
      await vi.advanceTimersByTimeAsync(0)
      expect(requests()).toContainEqual({
         call: `DELETE /squawks/${SQUAWK_ID}/read`,
         body: undefined
      })
      expect(shadow().querySelector(".thread")).toBeNull()
   })

   it("lists unread squawks under Unread", async () => {
      listed = squawkFixture({ unread: true })
      const squawk = await boot()
      squawk.open()
      await vi.advanceTimersByTimeAsync(0)
      click(".segment:nth-child(2)")
      expect(text(".segment.is-selected")).toBe("Unread1")
      expect(shadow().querySelectorAll(".item")).toHaveLength(1)

      // Without a pin the thread opens in the panel; back in the list it is read.
      click(".item")
      await vi.advanceTimersByTimeAsync(0)
      expect(text(".thread-title")).toBe("#12")
      press("Escape")
      expect(text(".empty")).toContain("All caught up")
   })

   it("shows a working claim and clears it from the thread", async () => {
      listed = squawkFixture({
         working: { by: ADAS_AGENT, since: new Date(Date.now() - 4 * 60_000).toISOString() }
      })
      const squawk = await boot()
      squawk.open()
      await vi.advanceTimersByTimeAsync(0)
      expect(text(".item .working")).toBe("working · 4 min")
      await vi.advanceTimersByTimeAsync(60_000)
      expect(text(".item .working")).toBe("working · 5 min")

      click(".item")
      await vi.advanceTimersByTimeAsync(0)
      expect(text(".thread-banner.is-working")).toContain("Agent · for Ada is working on this")
      click(".thread-banner.is-working .text-button")
      await vi.advanceTimersByTimeAsync(0)
      expect(requests()).toContainEqual({
         call: `DELETE /squawks/${SQUAWK_ID}/working`,
         body: undefined
      })
      expect(shadow().querySelector<HTMLElement>(".thread-banner.is-working")?.hidden).toBe(true)
      expect(shadow().querySelector(".item .working")).toBeNull()
   })
})

describe("launcher position, minimizing and hiding", () => {
   function group(): HTMLElement {
      const element = shadow().querySelector<HTMLElement>(".launcher-group")
      if (!element) throw new Error("launcher not rendered")
      return element
   }

   function hostHidden(): boolean {
      return document.getElementById("squawk-root")?.style.display === "none"
   }

   function stored(): unknown {
      return JSON.parse(localStorage.getItem("squawk:overlay") ?? "null")
   }

   function pointer(type: string, clientX: number): void {
      const pill = shadow().querySelector(".launcher-pill")
      if (!pill) throw new Error("launcher not rendered")
      // jsdom has no PointerEvent; the launcher reads only these fields.
      pill.dispatchEvent(
         new MouseEvent(type, { clientX, button: 0, bubbles: true, composed: true })
      )
   }

   function menuItem(label: string): void {
      const item = [...shadow().querySelectorAll<HTMLElement>(".launcher-menu-item")].find(
         button => button.textContent === label
      )
      if (!item) throw new Error(`menu item ${label} not rendered`)
      item.click()
   }

   function toggleKeys(target: EventTarget = window): void {
      press("Í", target, { code: "KeyS", altKey: true, shiftKey: true })
   }

   /** A page reload: the old overlay goes, a new one boots with the same storage. */
   async function reboot(attributes: Record<string, string> = {}): Promise<SquawkApi> {
      for (const cleanUp of leftovers.splice(0)) cleanUp()
      document.getElementById("squawk-root")?.remove()
      document.head.innerHTML = ""
      delete window.Squawk
      return boot([], attributes)
   }

   it("sits in the corner from data-position, and the reviewer's drag wins", async () => {
      await boot([], { position: "bottom-left" })
      expect(group().classList.contains("is-left")).toBe(true)

      localStorage.setItem("squawk:overlay", JSON.stringify({ side: "right" }))
      await reboot({ position: "bottom-left" })
      expect(group().classList.contains("is-left")).toBe(false)
   })

   it("moves to the corner it is dragged to and swallows the click that ends the drag", async () => {
      await boot()
      pointer("pointerdown", 900)
      pointer("pointermove", 600)
      expect(group().classList.contains("is-dragging")).toBe(true)
      pointer("pointerup", 200)
      click(".launcher")

      expect(group().classList.contains("is-left")).toBe(true)
      expect(group().classList.contains("is-dragging")).toBe(false)
      expect(group().style.translate).toBe("")
      expect(stored()).toEqual({ side: "left" })
      expect(group().hidden).toBe(false)

      await vi.advanceTimersByTimeAsync(0)
      click(".launcher")
      expect(group().hidden).toBe(true)
   })

   it("treats a short wobble as a click", async () => {
      await boot()
      pointer("pointerdown", 900)
      pointer("pointermove", 903)
      pointer("pointerup", 903)
      click(".launcher")
      expect(group().hidden).toBe(true)
      expect(stored()).toBeNull()
   })

   it("minimizes to the mark from its menu, keeps unread replies visible and remembers it", async () => {
      listed = squawkFixture({ unread: true })
      await boot()
      click(".launcher-mark")
      expect(shadow().querySelector<HTMLElement>(".launcher-menu")?.hidden).toBe(false)
      menuItem("Minimize")

      expect(shadow().querySelector<HTMLElement>(".launcher-menu")?.hidden).toBe(true)
      expect(group().classList.contains("is-minimized")).toBe(true)
      expect(shadow().querySelector<HTMLElement>(".launcher")?.hidden).toBe(true)
      expect(shadow().querySelector<HTMLElement>(".pin-button")?.hidden).toBe(true)
      expect(text(".mark-badge")).toBe("1")
      expect(shadow().querySelector<HTMLElement>(".mark-badge")?.hidden).toBe(false)
      expect(stored()).toEqual({ minimized: true })

      press("c")
      expect(group().classList.contains("is-minimized")).toBe(false)
      press("Escape")
      expect(group().classList.contains("is-minimized")).toBe(true)

      // Minimized, the mark expands the pill right away.
      click(".launcher-mark")
      expect(group().classList.contains("is-minimized")).toBe(false)
      expect(shadow().querySelector<HTMLElement>(".launcher-menu")?.hidden).toBe(true)

      localStorage.setItem("squawk:overlay", JSON.stringify({ minimized: true }))
      await reboot()
      expect(group().classList.contains("is-minimized")).toBe(true)
   })

   it("closes the menu with Escape before the page sees it", async () => {
      await boot()
      click(".launcher-mark")
      const pageEscape = vi.fn((event: KeyboardEvent) => event.defaultPrevented)
      document.addEventListener("keydown", pageEscape)
      press("Escape", document.body, { cancelable: true })
      document.removeEventListener("keydown", pageEscape)

      expect(shadow().querySelector<HTMLElement>(".launcher-menu")?.hidden).toBe(true)
      expect(pageEscape).toHaveReturnedWith(true)
   })

   it("explains how to come back before hiding until reload", async () => {
      await boot()
      click(".launcher-mark")
      menuItem("Hide until reload")
      expect(text(".launcher-menu")).toContain("until you reload")
      expect(text(".launcher-menu")).toContain("Squawk.show()")
      expect(hostHidden()).toBe(false)

      click(".launcher-hide")
      expect(hostHidden()).toBe(true)
      expect(stored()).toBeNull()

      // Hidden, the overlay's shortcuts are off and Escape stays the page's.
      press("c")
      expect(pinModeShown()).toBe(false)

      toggleKeys()
      expect(hostHidden()).toBe(false)

      await reboot()
      expect(hostHidden()).toBe(false)
   })

   function pinModeShown(): boolean {
      return shadow().querySelector<HTMLElement>(".pin-mode")?.hidden === false
   }

   it("stays hidden across reloads when hidden permanently, until shown again", async () => {
      await boot()
      click(".launcher-mark")
      menuItem("Hide permanently")
      expect(text(".launcher-menu")).toContain("also after reloading")
      click(".launcher-hide")
      expect(stored()).toEqual({ hidden: true })

      const squawk = await reboot()
      expect(hostHidden()).toBe(true)
      squawk.show()
      expect(hostHidden()).toBe(false)
      expect(stored()).toEqual({})
   })

   it("comes back for a deep link to a squawk", async () => {
      localStorage.setItem("squawk:overlay", JSON.stringify({ hidden: true }))
      await boot()
      expect(hostHidden()).toBe(true)

      history.replaceState(null, "", `/#squawk=${SQUAWK_ID}`)
      window.dispatchEvent(new HashChangeEvent("hashchange"))
      await vi.advanceTimersByTimeAsync(0)
      expect(hostHidden()).toBe(false)
      expect(text(".thread-title")).toBe("#12")
   })

   it("comes back for #squawk=show and drops it from the address", async () => {
      localStorage.setItem("squawk:overlay", JSON.stringify({ hidden: true }))
      history.replaceState(null, "", "/#/route&squawk=show")
      await boot()

      expect(hostHidden()).toBe(false)
      expect(location.hash).toBe("#/route")
      expect(stored()).toEqual({})
   })

   it("ignores the toggle while the page's own field has focus", async () => {
      await boot()
      const input = document.createElement("input")
      document.body.append(input)
      toggleKeys(input)
      input.remove()
      expect(hostHidden()).toBe(false)

      toggleKeys()
      expect(hostHidden()).toBe(true)
   })

   it("hides and shows the whole overlay through the API, also from the queue", async () => {
      const squawk = await boot([["hide"]])
      expect(hostHidden()).toBe(true)
      expect(stored()).toBeNull()

      squawk.show()
      expect(hostHidden()).toBe(false)
   })
})
