# POS till validation (MBM-384 / MBM-385 / MBM-387)

Checks the POS app on a real till against a server: install it from the
browser, add the server with one click, enrol the till into an organization,
use it, and revoke it. Work through the parts in order; note the step number
of anything that fails and send it back with a screenshot.

Written for **dev** (`https://mbm-dev1.tail2cac9d.ts.net:8080`). The same steps
work on any server: use its Tailscale name instead.

## 0. Before you start

| | |
|---|---|
| Where | A **Windows PC that acts as the till**, not the server itself. A second monitor only for C4 (customer display). |
| Network | Tailscale on that PC, signed in to the same tailnet as the server. |
| Address | `https://mbm-dev1.tail2cac9d.ts.net:8080`: always the name, never the IP (the certificate only matches the name). |
| Version | The latest deploy has finished. The POS app is **1.0.50**. |
| Accounts | **System administrator** (signs in to `/system`). **HXI admin** (an admin in HXI). **Test Org B local admin** (made when Test Org B was registered). Optional: a Test Org B employee with a sign-in card (C3). |
| PIN | The POS app asks for a PIN the first time. Pick one and keep it: it protects the server list. |

0.1. Uninstall any older Multi-Business POS app (Settings → Apps). In Task
Manager → **Details**, end `r710-agent.exe` if it is still listed.
*Why:* part A checks what a PC without the POS app sees. Uninstallers older
than 1.0.49 leave the R710 agent running, and then the page thinks the POS app
is installed.

0.2. Open the address in Chrome or Edge.
**Expect:** the sign-in page with a padlock (no certificate warning). Not
loading: check Tailscale is connected.

## A. Install the POS app from the browser

Proves a PC without the POS app is offered the download, and "Open in the POS
app" adds the server with nothing to type but the sign-in.

A1. Look at the sign-in page.
**Expect:** under *Sign In to Get Started*, a yellow box "🖥️ Is this PC a
till?" with **Download the POS app** and **Open in the POS app** (always shown
in a browser on a PC). At the bottom, a yellow banner "The R710 agent is not
running on this PC…" with Download / Open / Dismiss.

A2. **Download the POS app**, run `Multi-Business POS Setup 1.0.50.exe`, finish
the install (unknown publisher warning: **More info → Run anyway**).
**Expect:** the POS app opens on an empty server list, title
"Select Server — v1.0.50".

A3. Back in the browser, **Open in the POS app**.
**Expect:** the browser asks to open "Multi-Business POS": tick *Always allow*,
**Open**.

A4. Set your PIN in the POS app.
**Expect:** the **Add server** form, filled in: label like `mbm-dev1`, full URL
`https://mbm-dev1.tail2cac9d.ts.net:8080`, a note "Filled in from …", cursor in
Admin Email. (A PC that had the server before shows **Edit Server**: the
address must still be the DNS name and the Server IP field empty.)

A5. Type the **HXI admin** email and password, **Test Connection**, then
**Save Server**.
**Expect:** "✓ Connected and verified as admin (…)", the server in the list,
no certificate question. The system administrator does **not** pass this
check: it is not an admin inside an organization.

A6. Open the server and sign in as the HXI admin.
**Expect:** HXI's dashboard. The sidebar top shows **HXI**; on a wide screen
(1536 px+) the header also shows a green "🏢 HXI" badge. The title bar has no
organization yet (the till isn't enrolled).

A7. In the browser, reload the sign-in page.
**Expect:** the yellow banner at the bottom is gone (the agent now runs). The
"Is this PC a till?" box stays.

## B. Enrol the till into Test Org B

Proves a one-time code from `/system` places the till in an organization.

B1. In the POS app, sign out. In the browser on the same PC, sign in as the
**system administrator**.
**Expect:** you land on `/system`.

B2. **Organizations → Test Org B → Devices**. Leave the type on `POS_TILL`, **Create
enrolment code (24 h)**.
**Expect:** a code like `ABCD-EFGH-JKMN`, shown once, and **Open in the POS app
on this PC**. Write the code down.

B3. **Open in the POS app on this PC**, enter your PIN.
**Expect:** the server's **Edit** form opens with the code filled in.

B4. Till name (e.g. `Test Till 1`), the **Test Org B local admin** email and
password, **Test Connection**, **Save Server**.
**Expect:** saved, and the server **reopens by itself**: the title bar ends
with **— Test Org B**. Reopen Edit later: "Enrolled in Test Org B as Test
Till 1".

B5. In the server list (Ctrl+Shift+S, or the app menu), the active server shows
**Reopen**.
**Expect:** Reopen reloads it, still "— Test Org B". From POS app 1.0.53 it also
signs you out (sign in again).

B6. In the browser, reload the Test Org B **Devices** tab.
**Expect:** Test Till 1, POS_TILL, Active, enrolled today; the code shows as used.

B7. Use the same code again (Edit → code → Test Connection → Save).
**Expect:** "That enrolment code has already been used; ask for a new one".
The till stays enrolled.

## C. Use the till as Test Org B

C1. Sign in as a Test Org B user (the local admin is fine).
**Expect:** only Test Org B's businesses; nothing of HXI anywhere. Sidebar and
badge show **Test Org B**.

C2. Ring up a test sale in one of B's businesses.
**Expect:** B's own products; the sale saves.

C3. Optional: sign out, sign in with a Test Org B employee's card.
**Expect:** it signs in to Test Org B (card sign-in needs an enrolled till).

C4. Optional, second monitor: add items to a cart.
**Expect:** the customer display shows them.

C5. Optional, second monitor (POS app 1.0.53+): Ctrl+Shift+S to another server,
then back to this one.
**Expect:** each server asks you to sign in again. The customer screen shows the
customer display, or **Welcome!** until you sign in. It never shows a sign-in or
"not licensed" page, and no extra display window appears over the main screen.

C5. Sign out, sign in as the **HXI admin** on the same till.
**Expect:** HXI. A signed-in person always gets their own organization; the
enrolment only decides for the screens before sign-in.

## D. Temporary password (administrator reset)

D1. Browser, system administrator: Test Org B → **Local admins** → **Reset
password** on a test admin, type a temporary password (8+ characters).
**Expect:** the row shows "Must change password".

D2. On the till, sign in as that admin with the temporary password.
**Expect:** "Change your password"; nothing else opens until it is changed.
A wrong current password is refused.

D3. Change it.
**Expect:** signed out; the new password signs in; the old one doesn't.

## E. Revoke and enrol again

E1. System administrator: Test Org B → **Devices** → **Revoke** on Test Till 1.
**Expect:** "Test Till 1 revoked"; the row reads Revoked.

E2. On the till, sign out, wait about a minute, reload the sign-in page.
**Expect:** "This device is not recognised: its enrolment was revoked, or it
was enrolled on another server. Enrol it again." Someone already signed in
keeps working until they sign out.

E3. New code → **Open in the POS app on this PC** → PIN → till name, Test Org B
admin sign-in, Test Connection, Save.
**Expect:** enrolled again; the Devices tab lists the new enrolment as Active.

## If stuck

| What you see | What to do |
|---|---|
| No yellow banner in A1 | The R710 agent still runs: end `r710-agent.exe` (Task Manager → Details), reload. Phones show neither box nor banner. |
| **Open in the POS app** does nothing | The POS app isn't installed yet (the installer registers the link), or the browser prompt was dismissed. |
| "…is not an admin account on that server" | Use an organization's admin, not the system administrator. |
| A certificate question in the POS app | The server was added by IP. Use the Tailscale name. |
| "That enrolment code has expired" | Codes last 24 hours and work once: create a new one. |
| Blank screen / unstyled "Loading…" | The server's build is broken or mid-update: tell the AI (it is not the till). |
| Can't reach the server | Tailscale on the PC is off or on another tailnet. |

## Report

```
POS till validation on <server> (POS app 1.0.50)
Failed steps (number + what you saw):
Notes:
```
