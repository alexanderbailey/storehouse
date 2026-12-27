# Storehouse guide

To get it running, see the [quick start](../README.md#quick-start).

## Hosting it

Anything that runs Docker can host Storehouse, on amd64 or arm64 (such as a Raspberry Pi):

```sh
docker run -d --name storehouse --restart unless-stopped -p 8080:8080 \
  -v storehouse:/data --env-file .env ghcr.io/alexanderbailey/storehouse:latest
```

- Start `.env` from [.env.example](../.env.example).
- Everything is kept in `/data`: the database and the photos. Back that folder up.
- The photo of a date is deleted 30 days after the last of that entry is used up. Each product keeps one photo, for History and for the next time you add it.
- It must be served over HTTPS (your host's job), and the proxy must pass on `X-Forwarded-Proto`. Phones won't allow the camera, offline use or alerts without it.
- The first person to sign in owns the household and can invite others, so set `OWNER_EMAIL` before putting it online.
- Run one container only, and keep it running. It sends the morning message itself, so a host that stops idle apps will miss it.

### Images

| Tag | What it is |
| --- | --- |
| `latest` | The most recent [release](https://github.com/alexanderbailey/storehouse/releases) |
| `0.1.0`, `0.1` | A release, pinned |

To update, pull the image and recreate the container. The database is brought up to date as it starts, so back up first if you might want to go back.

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
| `list_stock` | What's in, soonest expiry first, by name, barcode, category, place or days left, with roughly how much is left of open packs, and what's been frozen or canned at home |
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

### Releasing

Set the version in `Cargo.toml`, run `cargo check` so `Cargo.lock` matches, merge to `main`, then tag it:

```sh
git tag v0.1.0 && git push origin v0.1.0
```

The [Release workflow](../.github/workflows/release.yml) runs the tests, publishes the image to GHCR for amd64 and arm64, and creates the GitHub release.
