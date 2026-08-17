FROM node:22-bookworm-slim AS dependencies

WORKDIR /app

RUN apt-get update \
  && apt-get install --yes --no-install-recommends python3 make g++ \
  && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./

RUN npm ci --omit=dev --no-audit --no-fund

FROM node:22-bookworm-slim AS runtime

ENV NODE_ENV=production

WORKDIR /app

RUN groupadd --gid 10001 bot \
  && useradd --uid 10001 --gid bot --create-home --shell /usr/sbin/nologin bot \
  && mkdir -p /app/data \
  && chown -R bot:bot /app

COPY --from=dependencies --chown=bot:bot /app/node_modules ./node_modules
COPY --chown=bot:bot package.json package-lock.json ./
COPY --chown=bot:bot src ./src

USER bot

VOLUME ["/app/data"]

CMD ["node", "src/index.js"]
