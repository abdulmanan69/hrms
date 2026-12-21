FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json* ./
RUN if [ -f package-lock.json ]; then npm ci; else npm install; fi
COPY tsconfig.json drizzle.config.ts ./
COPY src ./src
RUN npm run build

# Debian, not Alpine: the document reader (LiteParse) ships no musl build
FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
RUN apt-get update -qq && apt-get install -y -qq --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json* ./
RUN if [ -f package-lock.json ]; then npm ci --omit=dev; else npm install --omit=dev; fi
COPY --from=build /app/dist ./dist
COPY drizzle ./drizzle
RUN mkdir -p /data/uploads && chown -R node:node /data
USER node
# The OCR models that read scans and photos (services/docReader.ts). Their
# licence is not LiteParse's: see LICENSE beside them, which limits use by
# companies above a revenue or funding threshold. Build with OCR_MODELS= to
# leave them out; scans are then read with Tesseract. A failed download does
# not fail the build.
ARG OCR_MODELS=ocria-nano
RUN if [ -n "$OCR_MODELS" ]; then npx lit models pull "$OCR_MODELS" > /tmp/ocr-models.log 2>&1 && npx lit models list || (tail -5 /tmp/ocr-models.log; echo "OCR models not installed"); fi
EXPOSE 8080
CMD ["node", "dist/index.js"]
