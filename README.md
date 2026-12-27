<p align="center">
  <img src="docs/assets/logo.png" alt="" width="140"><br>
  <img src="docs/assets/title.png" alt="Storehouse" width="220">
</p>

<p align="center">
  <img src="https://img.shields.io/badge/rust-1.97-DEA584?logo=rust&logoColor=white" alt="Rust 1.97">
  <img src="https://img.shields.io/badge/axum-000000?logo=rust&logoColor=white" alt="axum">
  <img src="https://img.shields.io/badge/react-19-61DAFB?logo=react&logoColor=white" alt="React 19">
  <a href="https://github.com/alexanderbailey/storehouse/releases/latest"><img src="https://img.shields.io/github/v/release/alexanderbailey/storehouse?logo=github&logoColor=white" alt="Release"></a>
  <a href="https://github.com/alexanderbailey/storehouse/pkgs/container/storehouse"><img src="https://img.shields.io/badge/docker-ghcr.io-2496ED?logo=docker&logoColor=white" alt="Docker image on ghcr.io"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-green" alt="License MIT"></a>
</p>

Keeps track of what food and supplies you have, where they are, and what to use first. It's a web app you add to your phone's home screen, shared by one household, that you host yourself.

<p align="center">
  <img src="docs/assets/stock.png" alt="Everything in stock, soonest expiry first" width="250">
  <img src="docs/assets/date.png" alt="Photographing the date on a tin" width="250">
  <img src="docs/assets/sticker.png" alt="Which colour of sticker to put on it" width="250">
</p>

<p align="center">
  <img src="docs/assets/item.png" alt="One item, with its photo, date, sticker and place" width="250">
  <img src="docs/assets/settings.png" alt="Settings for stickers, alerts and the household" width="250">
  <img src="docs/assets/colours.png" alt="The sticker colours and the months they stand for" width="250">
</p>

## What it does

- **Quick to add things.** Scan the barcode, photograph the date, and say where it lives. AI can read labels and dates for you, or you can type them in.
- **Shows what to use first.** Everything is sorted by expiry, with one message in the morning when something needs using.
- **Keeps track of open packs.** Say roughly how much is left, such as half a bag of peas, and see everything that's open in one tap.
- **Knows that opening or freezing changes the date.** Open the houmous and it needs using within 3 days. Freeze the chicken and the clock stops until you defrost it. Homemade things can go by the day they were frozen, or sealed if you do your own canning.
- **Coloured stickers, if you like them.** Each colour stands for a stretch of dates, so you can see what's oldest just by looking at the shelf. It suggests one, and you can pick another or skip it.
- **Works offline.** Use it in the garage or cellar, and it catches up later.
- **Shared.** Invite the household with a link. Everyone sees the same stock.
- **Works with your AI assistant.** [Connect Claude, ChatGPT or another app](docs/guide.md#connecting-another-app) and ask what's for dinner. It can look but not change anything.

## Quick start

**One person in the household needs some basic technical skills:** using a terminal, signing up for a hosting service, and handling passwords and API keys. An AI agent can do much of the work, but you'll look after the server. Everyone else just opens an invite link on their phone.

You need somewhere to run it that stays on. Two extras can wait until later:

- **An email service (SMTP)** sends sign-in codes. Without one, you look them up in the server log and pass them on.
- **An AI API key** reads labels and dates from photos. Without one, you type them in.

### In the cloud, with an AI agent

Give this to Claude Code, or any agent that can run commands on your computer:

```text
Deploy Storehouse to Fly.io for me, following
https://raw.githubusercontent.com/alexanderbailey/storehouse/main/docs/deploy-to-fly.md
```

It asks you a few questions, and you sign in to [Fly.io](https://fly.io) yourself. The [instructions](docs/deploy-to-fly.md) are just as easy to follow by hand.

### On your own computer

```sh
docker run -d --name storehouse -p 8080:8080 -v storehouse:/data ghcr.io/alexanderbailey/storehouse:latest
```

Open **http://localhost:8080** and sign in. Your code appears in `docker logs storehouse`. This is good for trying it out, but phones need HTTPS for the camera, offline use and alerts.

## More

The [guide](docs/guide.md) covers settings, updates, backups, connecting other apps, and working on the code.

## Licence

MIT. See [LICENSE](LICENSE).
