# Works with Docker and Podman. See "Run it in a container" in README.md.
# Not Alpine: Blood Browser needs glibc.
FROM node:22-bookworm-slim

# Without certificates no https:// page opens, and without fonts text is missing or looks wrong.
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates fonts-liberation fonts-noto-core fonts-noto-cjk fonts-noto-color-emoji \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY *.mjs ./

# Mount a folder of yours here: lists are read from it, and pictures are saved in it.
WORKDIR /work
RUN chown node:node /work
USER node
ENTRYPOINT ["node", "/app/screenshots.mjs"]
CMD ["--help"]
