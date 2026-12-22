FROM node:22-slim AS node

FROM rust:1.97-slim-bookworm AS build
RUN rustup target add wasm32-unknown-unknown
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm
WORKDIR /src
COPY web/package.json web/package-lock.json web/
RUN cd web && PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm ci
COPY . .
# The web app is built first because the server carries it inside.
RUN cd web && npm run rules && npm run build
RUN cargo build --release --locked -p storehouse

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*
RUN useradd --uid 1000 app && mkdir /data && chown app /data
COPY --from=build /src/target/release/storehouse /usr/local/bin/storehouse
USER app
ENV DATA_DIR=/data PORT=8080
VOLUME /data
EXPOSE 8080
HEALTHCHECK CMD ["storehouse", "health"]
CMD ["storehouse"]
