# Storehouse

Keeps track of what food and supplies you have, where they are, and what to use first. It's a web app you add to your phone's home screen, shared by one household, that you host yourself.

- Scan a barcode, photograph the date, say where it lives
- Works offline and catches up later
- Optional coloured stickers that show what expires when
- One message in the morning when something needs using

## Run it

```sh
cp .env.example .env    # then fill it in
docker build -t storehouse .
docker run -d -p 8080:8080 -v storehouse:/data --env-file .env storehouse
```

- Everything is kept in `/data`. Back that folder up.
- It must be served over HTTPS (your host's job). Phones won't allow the camera, offline use or alerts without it.
- The first person to sign in owns the household and can invite others, so set `OWNER_EMAIL` before putting it online.

## Settings

| Variable | What it does |
| --- | --- |
| `OWNER_EMAIL` | The only address that can claim a new install |
| `SMTP_URL`, `SMTP_FROM` | Sends sign-in codes. Without them, codes appear in the server log |
| `AI_API_KEY` | Reads labels and dates from photos. Without it, you type them in |
| `AI_MODEL` | Defaults to `gpt-6-luna` |
| `AI_BASE_URL` | Any service with an OpenAI-style chat completions API. Needs `AI_MODEL` too |
| `AI_REASONING_EFFORT` | Defaults to `low` with OpenAI. `off` leaves it out |
| `PUSH_CONTACT` | A `mailto:` address push services can use to reach you |
| `PORT`, `DATA_DIR` | Default to `8080` and `/data` in Docker |

Label and date photos are sent to the AI service you choose. Barcodes are looked up on [Open Food Facts](https://world.openfoodfacts.org).

## Connecting another app

Add a connector in the other app (Claude, ChatGPT or anything else that speaks MCP) with the address `https://your-address/mcp`. It sends you to Storehouse to sign in and allow it (OAuth), and you can disconnect it in Settings, Connected apps. It can look but not change anything:

| Tool | What it gives |
| --- | --- |
| `list_stock` | What's in, soonest expiry first, by name, barcode, category, place or days left |
| `item_photo` | The photo of an entry, or of its date, as a picture the app can see |
| `history` | What was added, used or thrown away lately, with totals for each item |
| `places` | Where things are kept and how much is in each |
| `stickers` | The sticker colours and the dates they stand for now |

Photos are sent as 640px copies, made once when each photo is saved.

## Working on it

Needs Rust (with the `wasm32-unknown-unknown` target) and Node 22.

```sh
cd web && npm install
npm run rules              # builds the sticker rules for the phone; repeat after changing crates/rules
npm run build              # the server needs this to exist
cargo run -p storehouse    # http://localhost:8080, sign-in codes appear here
npm run dev                # or this alongside it, to see web changes as you make them
```

Tests: `cargo test`, `npm test`, and `npm run e2e`, which drives the whole app in a browser with a pretend camera and AI service.

Or all of them in Docker, without installing anything: `docker build --target test --shm-size 512m --output type=cacheonly .`

The Dockerfile needs BuildKit (Docker's `buildx`), which keeps compiled libraries in a cache, so the tests take about a minute after a change and an image build a few minutes. `docker builder prune` empties that cache; `docker builder prune --filter type!=exec.cachemount` clears everything else.
