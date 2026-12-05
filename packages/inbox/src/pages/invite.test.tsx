import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"
import { browserLocation } from "../api/client"
import { mockFetch, userAuthor } from "../test-fetch"
import { InvitePage } from "./invite"

afterEach(() => {
   vi.unstubAllGlobals()
   vi.restoreAllMocks()
   window.location.hash = ""
})

describe("InvitePage", () => {
   it("redeems only on the button and opens the granted site", async () => {
      window.location.hash = "#Secret123"
      const requests = mockFetch({
         "POST /api/invites/redeem": () => ({
            body: { siteKey: "reflekt.staging.example.com", user: userAuthor }
         })
      })
      const navigate = vi.spyOn(browserLocation, "navigate").mockImplementation(() => undefined)
      const user = userEvent.setup()

      render(<InvitePage />)
      expect(requests).toHaveLength(0)
      await user.click(screen.getByRole("button", { name: "Accept invite" }))

      expect(requests).toEqual([
         expect.objectContaining({
            method: "POST",
            url: "/api/invites/redeem",
            body: { secret: "Secret123" }
         })
      ])
      await vi.waitFor(() =>
         expect(navigate).toHaveBeenCalledWith("/sites/reflekt.staging.example.com")
      )
   })

   it("explains a used or expired link", async () => {
      window.location.hash = "#Used"
      mockFetch({
         "POST /api/invites/redeem": () => ({
            status: 404,
            body: { error: { code: "not_found", message: "This invite link is invalid" } }
         })
      })
      const user = userEvent.setup()

      render(<InvitePage />)
      await user.click(screen.getByRole("button", { name: "Accept invite" }))
      expect((await screen.findByRole("alert")).textContent).toContain("invalid")
   })

   it("needs the secret from the link", () => {
      render(<InvitePage />)
      expect(screen.getByRole("alert").textContent).toContain("incomplete")
      expect(screen.queryByRole("button", { name: "Accept invite" })).toBeNull()
   })
})
