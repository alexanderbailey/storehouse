# Needs BuildKit (the default `docker build` when buildx is installed). The cache mounts keep
# downloaded packages and compiled Rust libraries between builds, so rebuilding after a code change
# takes a minute or two instead of recompiling everything.
FROM node:22-slim AS node

FROM rust:1.97-slim-bookworm AS build
RUN rustup target add wasm32-unknown-unknown
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm
WORKDIR /src
COPY web/package.json web/package-lock.json web/
RUN --mount=type=cache,id=storehouse-npm,target=/root/.npm \
    cd web && PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm ci --prefer-offline
COPY . .
# The web app is built first because the server carries it inside. `target` lives in a cache, so
# the binary is copied out of it. web.rs is touched so the server always re-embeds the new web app,
# even when only files were added or removed (the libraries stay cached).
RUN --mount=type=cache,id=storehouse-cargo-registry,target=/usr/local/cargo/registry \
    --mount=type=cache,id=storehouse-target,target=/src/target,sharing=locked \
    cd web && npm run rules && npm run build && cd .. \
    && touch server/src/web.rs \
    && cargo build --release --locked -p storehouse \
    && cp target/release/storehouse /usr/local/bin/storehouse

# Every test, using the same caches. Not part of a normal build; run it with
#   docker build --target test --shm-size 512m .
# The browser tests drive the release binary built above, so nothing is compiled twice.
FROM build AS test
RUN apt-get update && apt-get install -y --no-install-recommends chromium fonts-dejavu-core && rm -rf /var/lib/apt/lists/*
RUN --mount=type=cache,id=storehouse-cargo-registry,target=/usr/local/cargo/registry \
    --mount=type=cache,id=storehouse-target,target=/src/target,sharing=locked \
    cd web && npm test && cd .. \
    && cargo test --release --locked \
    && cd web && CHROMIUM=/usr/bin/chromium STOREHOUSE_BIN=/usr/local/bin/storehouse node e2e/run.mjs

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
