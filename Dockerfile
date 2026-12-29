# The app for Google Cloud Run. google/setup.sh builds and starts it.
FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY server.mjs ./
COPY agent ./agent
COPY public ./public
USER node
CMD ["node", "server.mjs"]
