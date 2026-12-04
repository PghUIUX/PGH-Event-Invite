# PGH Event Invite

Secret-santa style gift exchange for a team or project. The admin creates an event and gets an invitation link. People open the link on their own phones, register with a name and a 4-digit passcode, and the admin approves them. Everyone saves a short wishlist, the admin runs the draw, and each person opens an envelope that shows who they give to and that person's wishlist.

One Cloudflare Worker serves the website and stores all the data as JSON. There is no separate database to set up.

```
public/   the website (plain HTML, CSS, JavaScript; no build step)
worker/   the Cloudflare Worker: serves /public and the data API
```

## Put it online (Cloudflare, free)

1. **Push this repo to GitHub** (GitHub Desktop: commit, then Push).
2. **Cloudflare dashboard > Workers & Pages > Create > Import a repository**, pick this repo.
   - The Worker name must be `pgh-event-invite` (it is set in `wrangler.jsonc`). If your Worker has another name, change `"name"` in `wrangler.jsonc` to match, or the build will stop with a name mismatch.
   - Leave the build command empty. The deploy command is `npx wrangler deploy`.
3. **Add the admin login as secrets.** Open the Worker > **Settings > Variables and Secrets > Add**, type **Secret**:
   - `ADMIN_EMAIL` = the email you will log in with
   - `ADMIN_PASSWORD` = a long password
4. Open `https://pgh-event-invite.YOUR-NAME.workers.dev/admin/` (the exact address is shown on the Worker page) and log in.

Invitation links look like `https://pgh-event-invite.YOUR-NAME.workers.dev/#/join/year-0081` and open on any phone.

Every push to `main` redeploys automatically. The data is kept between deploys.

GitHub Pages is not used any more. If you turned it on earlier, switch it off under Settings > Pages.

## How it works

## If the organiser also takes part

Tick **I am also taking part in this event** when you create the event (or later in **Event setup**, before the draw). Then nobody sees who gives to whom on the admin screens, not even the admin: the draft and the result show only who has opened their envelope. The organiser joins like everyone else through the invitation link and gets their own envelope. This hides the pairing on screen only: the data itself, and the **Export data** backup file, still contain it, so do not open the backup file.

### The super admin can read each wishlist

On the event page, the super admin sees a **View** button next to every participant's wishlist count in the **Participants** list. It opens what that person wrote: each gift and its link, or "Nothing saved yet". Other admins, including the owner of the event and admins invited to help, only see the count. The wishlist text is sent to the super admin's screen only. It does not show anyone who gives to whom.

### Which account am I using?

The top bar of the admin console shows the email of the account you are logged in with, in a small pill next to the Updated time, and the **Log out** pop-up repeats it. This matters when several people or devices use different admin accounts. A login that was made before this existed shows no email until you log in again.

### Drafts: draw again and pick the one you like

Every time you press **Draw names** or **Draw again**, the draft is kept and numbered: **Draft #1**, **#2**, **#3** and so on (the last 20 are kept). Tap a draft to look at it; the draft with the tick is the one that is sent when you confirm, and the newest is picked by default. Your pick is remembered. Each draft has a small **×** to close a draft you do not want (it asks you to confirm first); the others keep their numbers and a closed number is never reused. If you close the picked draft, the newest one left is picked. Closing the last draft is the same as cancelling the draw. After you send, the Draw box says which draft was used. Cancelling the draw, or approving or removing someone, throws all the drafts away. When the names are hidden you cannot compare drafts.

### Hiding the names

Drawing names shows a short shuffle and then the draft. **Hide names** (with a warning pop-up) takes the names off the screen: the server stops sending them, so the person drawing, such as an MC, can check the pairing, hide it, and hand the screen to an organiser who is also taking part. **Once you confirm and send the envelopes, the names are hidden by default.** **Show names** asks you to confirm first, because it shows the full pairing to anyone looking at the screen. There is no code: it relies on people being honest. For something stronger, use the tick box above. Both hide the pairing on screen only; the stored data and the **Export data** backup still contain it.

### Export the result

After the draw is confirmed and the names are showing, the **Who gives to whom** list has an **Export** button. It asks you to confirm, then opens a print window: choose **Save as PDF** as the printer. You get a clean one-page list with each giver, who they give to, the recipient's wishlist and whether each envelope is opened (works in any language). It is refused while the names are hidden and in an event where the organiser takes part (blind), so a file can never be used to get around hiding the names. Keep the file private.

### Run one event with other admins, and notifications

The owner of an event (the admin who made it, or the super admin) can **invite** another admin from the **Event admins** card on the event page, by typing the email of an existing admin account. Nothing is shared until that admin accepts. The invited admin gets a notification: a red number on the **bell** in the top bar, and a pop-up with **Accept** and **Reject** (it appears when they log in, or within about 45 seconds if they already have the page open; **Later** keeps it in the bell). Everything is listed in the bell, and opening it marks it as read. Once accepted, the event appears in their list marked **Shared with you by ...**, and they can manage it: approve people, change the setup, draw, send the envelopes, restart, and so on. Only the owner can delete the event or invite and remove admins. The bell also tells the owner when an invitation is accepted or declined, or when an admin leaves, and tells an admin when they are removed. The owner can cancel an invitation that has not been answered. An admin can **Leave** an event themselves. Removing an admin account removes them from every event and clears their notifications.

## Two links

- **Admin page:** `https://YOUR-SITE/admin/`. Keep this one to yourself. It is a separate page, so participants never receive the admin screens.
- **Participants:** the invitation link from each event, like `https://YOUR-SITE/#/join/abc-1234`. The main page has no admin button. Old `#/admin` links still work: they are sent on to `/admin/`.
- Hiding the admin address is only convenience. What protects the admin is the login (and the lockout after wrong tries).

| Who | What they can do |
|---|---|
| **Admin** (`/admin/`) | Create events, copy the invitation link, approve or reject people, set the gift limits, close or reopen wishlist editing, draw the names as a private draft as many times as you like, confirm to send the envelopes, and restart (to add more people), see who gives to whom, end or delete an event (3-day undo), export or import a JSON backup. |
| **Participant** (invitation link) | Join only through the link. After approval, save a wishlist (up to the admin's maximum, at least the minimum). After the draw, open the envelope, and keep editing the wishlist until the admin closes editing. Each save sends an update to the person gifting to them. |

Accounts are one-time: they work only for the event whose link was used, and they close when the admin ends the event.

## Data and security

- **JSON data store.** All data is JSON in one Durable Object, which handles one request at a time, so two people saving together never overwrite each other. Each event is its own JSON document.
- **Backup.** Admin > Events > **Export data** downloads everything as one JSON file. **Import** restores it. Keep the file private: it contains passcode hashes.
- **Admin login** comes from the two secrets above, not from the code. The "create the admin" screen is switched off on the live server, so nobody can claim the admin account. After 10 wrong tries the admin login pauses for 10 minutes.
- **Passcodes** are salted and hashed, never stored or shown in plain text. A person is locked out for 15 minutes after 5 wrong tries.
- **Forgot passcode** needs the admin's approval and a one-time token kept by the person who asked.
- **Secrecy of the draw.** The server only sends a person their recipient after they open the envelope. Only the admin sees the full pairings.
- All text shown is HTML-escaped, and the page has a Content Security Policy.
- The free Cloudflare plan is plenty for team use.

## Try it on your computer

Needs Node 20.19 or newer.

### While you are editing: `npm run dev` (refreshes by itself)

```bash
npm install    # once: installs Vite, the tool that refreshes the browser for you
npm run dev    # then open http://localhost:5173   admin: http://localhost:5173/admin/  (admin@example.com / admin123)
```

Leave it running. Save a file and the browser refreshes by itself in a fraction of a second: pages (`public/js`, `public/admin`, `public/index.html`), styles (`public/css`) and also the server rules (`public/js/logic.js`), which no longer need a restart. You stay logged in after a refresh. Data is kept in `dev-data.json`, the same file `npm start` uses. To use it on a phone on the same Wi-Fi, run `npm run dev -- --host` and open the Network address it prints. This is only for working on your computer; the live site is deployed as before.

### Just trying it: `npm start` (no install)

```bash
npm start      # participants: http://localhost:8080   admin: http://localhost:8080/admin/  (admin@example.com / admin123)
npm test       # runs the tests
```

`npm start` is a small local server that keeps data in `dev-data.json`. It does not refresh by itself: press Refresh after a change, and stop and start it again after changing `public/js/logic.js`. Set `ADMIN_EMAIL` and `ADMIN_PASSWORD` first (for either command) to use your own admin login.

## Not included

- Live push updates. Screens refresh when you press Refresh, when you return to the tab, and every 20 to 45 seconds.
- Email or WhatsApp notifications.
- Removing someone after the draw. Restart cancels the draw so people can be added or removed, then you draw again.
