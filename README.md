# PGH Event Invite

Secret-santa style gift exchange for a team or project. The admin creates an event and gets an invitation link. People register with a name and a 4-digit passcode, the admin approves them, everyone saves a short wishlist, and the admin runs the draw. Each person then opens an envelope that shows who they give to and that person's wishlist.

It is a plain static website. There is no server and no database: the app keeps all its data as one JSON document in the browser (`localStorage`), and you can export that JSON as a backup file.

## Read this first: the data lives in one browser

Because there is no server, the data exists only in the browser where the event was created.

- The admin and the participants must use **the same browser on the same computer or phone** (for example a shared laptop or tablet at an event, or one phone passed around). Each person opens the invitation link in their own tab.
- Someone on a different phone or computer opens the same website but sees **empty data**. They cannot join the admin's event.
- Clearing the browser's site data deletes everything. Use **Export data** now and then, and **Import** to restore.
- This is built for trust, not secrecy. The pairings are stored as plain JSON in the browser, so anyone on that browser who opens the developer tools can read them.

If you need people to join from their own phones, the data has to live on a server. That is a bigger change.

## How it works

| Who | What they can do |
|---|---|
| **Admin** (`#/admin`) | Create the admin account on first use. Create events, copy the invitation link, approve or reject people, set the gift limits, close or reopen wishlist editing, run the draw and redraw, see who gives to whom, end or delete an event (3-day undo), export or import a backup. |
| **Participant** (invitation link) | Join only through the link. After approval, save a wishlist (up to the admin's maximum, at least the minimum). After the draw, open the envelope, and keep editing the wishlist until the admin closes editing. Each save sends an update to the person gifting to them. |

Accounts are one-time: they work only for the event whose link was used, and they close when the admin ends the event.

Invitation links look like `https://YOUR-USER.github.io/PGH-Event-Invite/#/join/year-0081`.

## Put it online with GitHub Pages

1. Push this repo to GitHub (the files are at the top level, with `index.html` in the root).
2. **Settings > Pages**.
3. Under **Build and deployment**, set **Source** to **Deploy from a branch**, branch **main**, folder **/ (root)**, then Save.
4. After a minute the site is at `https://YOUR-USER.github.io/PGH-Event-Invite/`. Open `.../#/admin` to create the admin account.

On a free GitHub account the repository has to be public for Pages to work. The code contains no passwords. The admin account you create is stored (hashed) only in your browser.

## Try it on your computer

Needs Node 20 or newer.

```bash
npm start      # then open http://localhost:8080
npm test       # runs the rules tests
```

Opening `index.html` by double-clicking will not work, because browsers block JavaScript modules from `file://`. Use `npm start`.

## How the data is stored

- All rules live in `js/logic.js`. It takes the data and a request (for example "approve this person") and returns the new data. It has no browser code in it, so it is tested with `npm test`.
- `js/api.js` loads the JSON from `localStorage`, runs a rule, and saves it back. A browser lock (`navigator.locks`) stops two tabs from saving at the same moment.
- Passcodes and the admin password are salted and hashed, never stored in plain text. A person is locked out for 15 minutes after 5 wrong passcodes.
- **Forgot passcode** needs the admin's approval and a one-time token kept by the person who asked.
- The server-style safety checks still apply in the code: the recipient is only revealed after the person opens the envelope, and all text shown is HTML-escaped.
- **Forgot the admin password?** It cannot be recovered. On the login screen, "Forgot password?" lets you erase everything and start again.

## Files

```
index.html        the page
css/app.css       styles
js/main.js        routing
js/admin.js       admin screens
js/participant.js participant screens
js/api.js         saves and loads the JSON, backup export/import
js/logic.js       all the rules
test/             automated tests
tools/serve.js    tiny local web server
```
