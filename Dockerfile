FROM node:26-alpine AS build
WORKDIR /app
ENV NPM_CONFIG_FUND=false \
    NPM_CONFIG_AUDIT=false
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json vite.config.ts index.html ./
COPY src ./src
RUN npm run build

FROM node:26-alpine AS runtime
WORKDIR /app
RUN echo "os-refresh 2026-12-08" && apk upgrade --no-cache
ENV NODE_ENV=production \
    PORT=3021
COPY --from=build /app/dist ./dist
COPY server.js ./server.js
COPY server ./server
COPY supabase ./supabase
COPY package.json ./package.json
USER node
EXPOSE 3021
CMD ["node", "server.js"]
