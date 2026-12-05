import { render, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter, Outlet, Route, Routes } from "react-router"
import { afterEach, describe, expect, it, vi } from "vitest"
import { SitePage } from "../pages/site"
import { mockFetch, userAuthor } from "../test-fetch"
import { ToastProvider } from "./toast"

const guestUser = {
   ...userAuthor,
   id: "3c1c2a4e-8b7d-4c1a-9e2f-1a2b3c4d5e6f",
   email: "milde@school.example",
   name: null
}

const pendingInvite = {
   id: "4d1c2a4e-8b7d-4c1a-9e2f-1a2b3c4d5e6f",
   siteKey: "main",
   email: "pending@school.example",
   createdBy: userAuthor,
   createdAt: "2026-12-01T10:00:00.000Z",
   expiresAt: "2026-12-15T10:00:00.000Z"
}

function renderSite(guest: boolean | undefined) {
   return render(
      <ToastProvider>
         <MemoryRouter initialEntries={["/sites/main"]}>
            <Routes>
               <Route element={<Outlet context={{ guest }} />}>
                  <Route path="/sites/:key" element={<SitePage />} />
               </Route>
            </Routes>
         </MemoryRouter>
      </ToastProvider>
   )
}

const emptySite = {
   "GET /api/sites": () => ({ body: { items: [] } }),
   "GET /api/squawks": () => ({ body: { items: [], nextCursor: null } })
}

afterEach(() => {
   vi.unstubAllGlobals()
})

describe("GuestsPanel", () => {
   it("is not offered to guests", async () => {
      mockFetch(emptySite)
      renderSite(true)
      expect(await screen.findByText("No open squawks")).toBeTruthy()
      expect(screen.queryByRole("button", { name: "Guests" })).toBeNull()
   })

   it("creates an invite link, lists guests and invites, and revokes a guest", async () => {
      let revoked = false
      const requests = mockFetch({
         ...emptySite,
         "GET /api/sites/main/guests": () => ({
            body: {
               invites: [pendingInvite],
               guests: revoked
                  ? []
                  : [
                       {
                          user: guestUser,
                          invitedBy: userAuthor,
                          grantedAt: "2026-12-02T10:00:00.000Z"
                       }
                    ]
            }
         }),
         "POST /api/sites/main/invites": () => ({
            status: 201,
            body: {
               invite: { ...pendingInvite, email: "new@school.example" },
               url: "http://squawk.test/invite#Secret123"
            }
         }),
         [`DELETE /api/sites/main/guests/${guestUser.id}`]: () => {
            revoked = true
            return { status: 204 }
         }
      })
      const user = userEvent.setup()
      renderSite(false)

      await user.click(await screen.findByRole("button", { name: "Guests" }))
      expect(await screen.findByText("pending@school.example")).toBeTruthy()

      await user.type(screen.getByRole("textbox", { name: "Email" }), "new@school.example")
      await user.click(screen.getByRole("button", { name: "Create invite link" }))
      const link = await screen.findByRole("textbox", { name: "Invite link" })
      expect((link as HTMLInputElement).value).toBe("http://squawk.test/invite#Secret123")
      expect(requests.find(request => request.method === "POST")?.body).toEqual({
         email: "new@school.example"
      })

      await user.click(screen.getByRole("button", { name: `Revoke ${guestUser.email}` }))
      const confirm = screen.getByRole("group", { name: `Revoke ${guestUser.email}?` })
      await user.click(within(confirm).getByRole("button", { name: "Yes" }))
      await vi.waitFor(() => expect(revoked).toBe(true))
      await vi.waitFor(() =>
         expect(screen.queryByRole("button", { name: `Revoke ${guestUser.email}` })).toBeNull()
      )
   })
})
