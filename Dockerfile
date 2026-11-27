FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production QP_BIND=0.0.0.0 QP_DATA_DIR=/data/sites QP_AUTH_FILE=/config/auth.json
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && mkdir -p /data/sites && chown -R node:node /data
COPY --from=build /app/dist ./dist
COPY src/server ./src/server
COPY src/shared ./src/shared
USER node
EXPOSE 4521
CMD ["npm", "start"]
