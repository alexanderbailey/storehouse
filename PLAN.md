# Storehouse: plan

An app for keeping track of a household's stored food and supplies: what you have, where it is, and when it expires.

Status: planning only. Nothing has been built yet.

## What it is

- A web app you add to your phone's home screen (PWA), for iPhone and Android
- One stock list shared by the household
- Self-hosted: one Docker container per household

## Adding an item

1. Scan the barcode to see the product's name and photo. It checks your own items first, then Open Food Facts (a free database).
2. If the barcode isn't found, photograph the label. AI fills in the details and the photo is saved.
3. Photograph the expiry date. AI reads it, and you confirm or correct it.
4. Set the quantity and location ("3, garage").
5. If the household uses stickers, the app tells you which colour to put on it.

- Everything can also be typed in by hand.
- Any supplies can be added, not just food. Each item has a category, and the expiry date is optional.
- Each date is marked as "best before" or "use by".
- Items with the same expiry date share one entry (6 tins, one entry). A different date gets its own entry.

## Stickers (optional)

- Each household chooses whether to use stickers during setup, and can switch them on or off later in settings
- With stickers off, nothing about them appears anywhere, and the rest of the app works the same
- Switching them off keeps the colour setup, in case they're switched back on

When stickers are on:

- Default: 7 colours, each covering a fixed half-year (Jan–Jun, Jul–Dec), so 3.5 years in total
- Placeholder colours: red, orange, yellow, green, blue, purple, pink
- Colours, dates and period lengths can all be changed
- The app warns you if a date falls outside your periods, or if a colour is about to be reused while old stock still has it

## Finding and using stock

- Search, and filter by category, location or expiry (and by colour, if stickers are on)
- "Use one" button to reduce the quantity
- Used-up items move to a history, where they can be quickly added again
- Expired items stay in the list, clearly marked, until someone removes them

## Expiry alerts

- An "expiring soon" list in the app, plus push notifications
- Default: 3 months and 1 month before, which can be changed
- "Use by" and "best before" alerts are worded differently
- On iPhone, push needs the app added to the home screen

## Household

- Built-in sign-in, with invite links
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
- `web-push` for notifications
- `rmcp` for the MCP layer
- Claude API for reading photos. This is optional: without a key, details are typed in.

**Phone: TypeScript and React**
- Built with Vite
- Sticker rules are written once in Rust and compiled to WebAssembly for the phone, so both sides always agree

**Docker**
- One container, serving everything on one port
- All data in one folder, which the host must keep persistent
- Settings passed in as environment variables
- HTTPS, domains and certificates are the hosting service's job. The camera, offline mode and push only work over HTTPS.

## Build order

1. Sign-in and invites, stock list, barcode scanning, typed expiry dates, stickers, Dockerfile
2. Label and expiry photos
3. Offline use and sync (the data is designed for this from step 1)
4. Expiry alerts
5. MCP layer, so a separate meal-prep app can see what's in stock

## Later, maybe

- Minimum stock levels ("always keep 10 tins of tomatoes") and a shopping list of what's short
- A copy of the food database on the server, so new barcodes work without internet

## Still to decide

- The real sticker colours, and their order
