import { expect, test } from "bun:test"
import { PasswordPages } from "./pages"

const pages = PasswordPages({ sendCode: async () => {} })

test("pages escape what the visitor typed", async () => {
  const form = new FormData()
  form.set("email", `"><script>alert(1)</script>`)
  const response = await pages.login(new Request("http://x"), form, { type: "invalid_password" })
  const html = await response.text()
  expect(response.status).toBe(401)
  expect(html).not.toContain("<script>alert")
  expect(html).toContain(`value="&#34;&#62;&#60;script&#62;alert(1)&#60;/script&#62;"`)
})
