# Needs BuildKit (the default `docker build` when buildx is installed). The cache mounts keep
# downloaded packages and compiled Rust libraries between builds, so only changed code is compiled.
# The release build still optimises the whole program at the end (LTO), which takes a few minutes.
FROM node:22-slim AS node

FROM rust:1.97-slim-bookworm AS deps
RUN rustup target add wasm32-unknown-unknown
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm
WORKDIR /src
COPY web/package.json web/package-lock.json web/
RUN --mount=type=cache,id=storehouse-npm,target=/root/.npm \
    cd web && PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm ci --prefer-offline

# The web app first, because the server carries it inside.
FROM deps AS web
COPY . .
RUN --mount=type=cache,id=storehouse-cargo-registry,target=/usr/local/cargo/registry \
    --mount=type=cache,id=storehouse-target,target=/src/target,sharing=locked \
    cd web && npm run rules && npm run build

# `target` lives in a cache, so the binary is copied out of it. web.rs is touched so the server always
# re-embeds the new web app, even when only files were added or removed (the libraries stay cached).
FROM web AS build
RUN --mount=type=cache,id=storehouse-cargo-registry,target=/usr/local/cargo/registry \
    --mount=type=cache,id=storehouse-target,target=/src/target,sharing=locked \
    touch server/src/web.rs \
    && cargo build --release --locked -p storehouse \
    && cp target/release/storehouse /usr/local/bin/storehouse

# Every test, using the same caches. Not part of a normal build; run it with
#   docker build --target test --shm-size 512m --output type=cacheonly .
# The browser is installed before any code is copied, so it stays cached. Everything here builds in
# debug mode, which only recompiles what changed, so tests never wait for the optimised release build.
FROM deps AS test
RUN apt-get update && apt-get install -y --no-install-recommends chromium fonts-dejavu-core && rm -rf /var/lib/apt/lists/*
COPY --from=web /src /src
RUN --mount=type=cache,id=storehouse-cargo-registry,target=/usr/local/cargo/registry \
    --mount=type=cache,id=storehouse-target,target=/src/target,sharing=locked \
    cd web && npm test && cd .. \
    && cargo test --locked \
    && touch server/src/web.rs \
    && cd web && CHROMIUM=/usr/bin/chromium npm run e2e

FROM debian:bookworm-slim
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
RUN useradd --uid 1000 app && mkdir /data && chown app /data
COPY --from=build /usr/local/bin/storehouse /usr/local/bin/storehouse
USER app
ENV DATA_DIR=/data PORT=8080
VOLUME /data
EXPOSE 8080
HEALTHCHECK CMD ["storehouse", "health"]
CMD ["storehouse"]
