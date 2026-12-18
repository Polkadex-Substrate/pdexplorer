# Polkadex payout bot (#199). Build from the repository root:
#   docker build -f payout-bot/Dockerfile -t polkadex-payout-bot .
# The image holds the package files, the two import-free libs the bot uses and payout-bot/. Nothing else of the
# explorer is copied. It runs as the unprivileged "node" user (uid 1000).
FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund && npm cache clean --force
COPY lib/payout-split.js lib/era-exposure.js ./lib/
COPY payout-bot/ ./payout-bot/
USER node
ENTRYPOINT ["node","payout-bot/index.js"]
