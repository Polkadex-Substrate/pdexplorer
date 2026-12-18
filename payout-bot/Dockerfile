# Polkadex payout bot (#199). Build from the repository root:
#   docker build -f payout-bot/Dockerfile -t polkadex-payout-bot .
# The image holds the package files, the two import-free libs the bot uses and payout-bot/. Nothing else of the
# explorer is copied. It runs as the unprivileged "node" user (uid 1000).
# The base image is the exact one the explorer backend uses (Dockerfile.backend): a pinned Node version plus its
# digest, so a rebuild gets the same bytes. When the backend's FROM line moves to a new version and digest, move
# this one with it (the payout bot config test checks they match).
FROM node:22.11-alpine@sha256:b64ced2e7cd0a4816699fe308ce6e8a08ccba463c757c00c14cd372e3d2c763e
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund && npm cache clean --force
COPY lib/payout-split.js lib/era-exposure.js ./lib/
COPY payout-bot/ ./payout-bot/
USER node
ENTRYPOINT ["node","payout-bot/index.js"]
