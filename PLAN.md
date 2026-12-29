# Storehouse: plan

An app for keeping track of a household's stored food and supplies: what you have, where it is, and when it expires.

Status: built. See README.md to run it.

## What it is

- A web app you add to your phone's home screen (PWA), for iPhone and Android
- One stock list shared by the household
- Self-hosted: one Docker container per household

## Adding an item

1. Scan the barcode to see the product's name and photo. It checks your own items first, then Open Food Facts (a free database).
2. If the barcode isn't found, photograph the label. AI fills in the details and the photo is saved.
3. Photograph the expiry date. AI reads it, and you confirm or correct it.
4. Set the quantity and location ("3, garage").
5. If the household uses stickers, the app suggests which colour to put on it.

- Everything can also be typed in by hand.
- Any supplies can be added, not just food. Each item has a category, and the expiry date is optional.
- Each date is marked as "best before", "use by", "frozen on" or "sealed on" (for home canning). Homemade things usually have only the day they were frozen or sealed, with a rough date to use them by if wanted. For canning that starts at a year, and can be many.
- Items with the same expiry date share one entry (6 tins, one entry). A different date gets its own entry.

## Stickers (optional)

- Each household chooses whether to use stickers during setup, and can switch them on or off later in settings
- With stickers off, nothing about them appears anywhere, and the rest of the app works the same
- Switching them off keeps the colour setup, in case they're switched back on

When stickers are on:

- Default: 7 colours, each covering a fixed half-year (Jan–Jun, Jul–Dec), so 3.5 years in total
- Default colours: red, orange, yellow, green, blue, purple, pink
- Colours, dates and period lengths can all be changed
- The app tells you if a date falls outside your periods
- The app suggests a colour from the expiry date when something is added. You can pick another, or no sticker. Nothing going in a freezer has one suggested
- After that the sticker has nothing to do with the date. Only you change it: a new date, or new colours in settings, leave it alone
- Removing a colour leaves its months without one, so the others keep their dates

## Finding and using stock

- Search, and filter by category, location, expiry, sticker or what's open
- The expiry filter takes any dates, with quick choices such as the next 30 days. Tapping a colour fills in the dates it stands for
- The sticker filter goes only by what's stuck on something, including nothing
- "Use one" button to reduce the quantity
- An open pack has its own entry, showing roughly how much is left: nearly full, about half or a little left. "Open one" takes it from the sealed ones, and things can be added already open
- Opening something asks how many days it keeps, and remembers that for the product. The open pack then goes by that or the printed date, whichever comes first
- "Freeze" swaps the date for a rough one months away, and "Defrost" gives it a use by of a day or so. The printed date is always kept, and none of this changes its sticker
- History shows everything used, thrown away or removed, adding up month by month as the stock goes down, with who and when. Anything there can be quickly added again
- Expired items stay in the list, clearly marked, until someone removes them

## Expiry alerts

- An "expiring soon" list in the app, plus push notifications
- One alert per item: 3 days before a use by, 30 days before a best before. Both can be changed.
- Opened and defrosted things only keep for days, so those alerts come the day before and on the day. Frozen things get a week at most
- Sent together as one message in the morning
- "Use by" and "best before" alerts are worded differently
- On iPhone, push needs the app added to the home screen

## Household

- Sign in with a 6-digit code sent by email, and join through an invite link
- One household per install
- Everyone can add, edit and use stock
- Only the owner can invite people or change the sticker setup, including switching stickers on or off

## Offline

- The stock list is kept on each phone, so browsing, adding and editing work without a connection
- Changes sync when the phone can reach the server again
- Barcodes scanned before work offline. New barcodes and photos wait until there's a connection.
- If two people change the same item while offline, quantity changes add up (you each use one, the total drops by two). For anything else, the latest edit wins.

## Tech

**Server: Rust**
- Axum for the web server and API
- SQLite through SQLx for the database
- Photos stored as files next to the database
- `web-push-native` for notifications
- `rmcp` for the MCP layer
- OpenAI for reading photos, or any service with the same API. This is optional: without a key, details are typed in.

**Phone: TypeScript and React**
- Built with Vite
- Sticker rules are written once in Rust and compiled to WebAssembly for the phone, so both sides always agree

**Docker**
- One container, serving everything on one port
- All data in one folder, which the host must keep persistent
- Settings passed in as environment variables
- HTTPS, domains and certificates are the hosting service's job. The camera, offline mode and push only work over HTTPS.

## Later, maybe

- Minimum stock levels ("always keep 10 tins of tomatoes") and a shopping list of what's short
- A copy of the food database on the server, so new barcodes work without internet
