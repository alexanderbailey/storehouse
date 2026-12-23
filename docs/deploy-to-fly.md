# Deploying Storehouse to Fly.io

Instructions for an AI agent deploying Storehouse for someone. They work just as well by hand.

The result is one small, always-on machine with a volume for its data, at `https://<app>.fly.dev`. It runs the published image, so there's no need to clone the repository or build anything.

## Ground rules

- **Never read or print the person's passwords or keys.** They go in a file the person fills in (step 3). Don't ask for them in chat, and don't open the file afterwards.
- **Set `OWNER_EMAIL` before the first deploy.** Without it, the first stranger to find the address can claim the household.
- **Run exactly one machine, and leave it running.** The database is on one volume, so a second machine would be a separate, empty household. The morning message and offline photos are handled in the background, so don't turn on auto-stop to save money.
- **Ask before deleting anything**, especially an app or volume. The volume holds all of their data.

## 1. Ask the person

1. **An app name.** It becomes the address and must be unique across Fly.io, such as `smith-storehouse`.
2. **Where they live**, to choose the closest region. `fly platform regions` lists them.
3. **The owner's email address.** Only this address can claim the new install.
4. **Do they have an email service (SMTP) to send sign-in codes?** Without one, codes only appear in the server log. That's fine to start with, but tedious once other people join. It can be added later. Fly.io blocks port 25, so use 465 or 587.
5. **Do they want AI to read labels and dates from photos?** It needs an API key from OpenAI, or from any service with an OpenAI-style chat completions API, and the photos are sent there. Without one, they type details in. It can be added later.

Tell them that Fly.io needs an account, and a card for anything that stays running. Check [Fly.io's pricing](https://fly.io/pricing.md) and tell them the current cost of one always-on `shared-cpu-1x` machine with 256 MB and a 1 GB volume before you go on. The volume grows by itself if it fills up, to 5 GB at most, and each extra GB adds a little to the bill.

## 2. Set up

If `fly version` fails, [install flyctl](https://fly.io/docs/flyctl/install/). If `fly auth whoami` fails, ask the person to run `fly auth login`, which opens their browser.

Make a folder to keep, such as `storehouse-fly`, and work in it. Create `fly.toml`, changing `app` and `primary_region`:

```toml
app = "smith-storehouse"
primary_region = "lhr"

[build]
  image = "ghcr.io/alexanderbailey/storehouse:latest"

[mounts]
  source = "storehouse_data"
  destination = "/data"
  initial_size = "1gb"
  snapshot_retention = 14
  # Adds 1 GB whenever it's 80% full, up to 5 GB (the most Fly.io's Free plan allows).
  auto_extend_size_threshold = 80
  auto_extend_size_increment = "1GB"
  auto_extend_size_limit = "5GB"

[http_service]
  internal_port = 8080
  force_https = true
  auto_stop_machines = "off"
  auto_start_machines = false

  [[http_service.checks]]
    grace_period = "10s"
    interval = "30s"
    timeout = "5s"
    method = "GET"
    path = "/api/health"

[[vm]]
  size = "shared-cpu-1x"
  memory = "256mb"
```

Then create the app. If the name is taken, ask for another and change `fly.toml` to match.

```sh
fly apps create smith-storehouse
```

## 3. Settings and keys

Create `secrets.env` with the owner's email filled in, leaving out any lines they don't need:

```sh
OWNER_EMAIL=owner@example.com

# Email. Set both or neither.
SMTP_URL=smtps://user:password@smtp.example.com
SMTP_FROM=Storehouse <storehouse@example.com>

# Reading photos.
AI_API_KEY=
# Only for services other than OpenAI. Set both.
# AI_BASE_URL=
# AI_MODEL=
```

- `smtps://` uses port 465. For port 587, use `smtp://user:password@smtp.example.com:587?tls=required`.
- Special characters in the SMTP username or password must be percent-encoded, so `@` becomes `%40`.

Ask the person to fill in the rest in their own editor and tell you when they've saved it. Then import it and delete it, without opening it:

```sh
fly secrets import --stage < secrets.env && rm secrets.env
fly secrets list
```

`fly secrets list` shows names, not values. Don't go on unless `OWNER_EMAIL` is there.

## 4. Deploy

```sh
fly deploy --ha=false
```

`--ha=false` matters: by default Fly.io creates two machines. This also creates the volume.

## 5. Check it

```sh
curl -fsS https://smith-storehouse.fly.dev/api/health    # ok
fly machine list                                         # one machine, started
fly volumes list                                         # one volume, attached to it
fly logs --no-tail                                       # no errors
```

A new address can take a minute or two to start working.

## 6. Hand over

Tell the person to:

1. Open `https://<app>.fly.dev` **on their phone** and sign in with the owner's email.
2. Enter the code they're emailed. Without SMTP, find it with `fly logs --no-tail` (`Sign-in code for ...`). It works for 10 minutes.
3. Add it to their home screen from the browser's share or menu button, and open it from there. iPhones only allow alerts this way.
4. Turn on alerts, and invite the rest of the household, in Settings.

Also tell them where the `storehouse-fly` folder is, since updates need it. It holds no secrets.

## Later

Run these in the same folder.

| To | Do this |
| --- | --- |
| Update | `fly deploy --ha=false` fetches the latest image |
| Add or change a setting | Repeat step 3 without `--stage`, with just the lines that change. It restarts by itself |
| Use their own domain | `fly certs add storehouse.example.com`, then add the DNS records it shows |
| Back up now | `fly volumes list`, then `fly volumes snapshots create <volume id>`. Fly.io also takes one a day, kept for 14 days |

People have to sign in and turn on alerts again after a change of address, so choose a domain early.

## If something's wrong

- **Fly.io can't fetch the image:** check that `docker manifest inspect ghcr.io/alexanderbailey/storehouse:latest` works. If it's denied, the image isn't public.
- **The machine keeps restarting:** `fly logs --no-tail` says why. Usually it's a setting, such as `SMTP_URL` without `SMTP_FROM`.
- **No code arrives:** if the log says `Ignored a sign-in request`, the address isn't `OWNER_EMAIL` or an invited member. If it says `Couldn't send the sign-in email`, check the SMTP settings.
- **It stops after five minutes:** the Fly.io account has no card yet.
