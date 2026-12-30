FROM node:24-trixie-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY cli/package.json ./cli/
RUN npm ci --workspaces=false
COPY vite.config.ts tsconfig.json ./
COPY src ./src
RUN npx --no-install vite build
RUN npm ci --omit=dev --workspaces=false && mkdir -p /data/sites && chown -R node:node /data

FROM gcr.io/distroless/nodejs24-debian13:nonroot
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 GS_DATA_DIR=/data/sites GS_AUTH_FILE=/config/auth.json \
    PATH=/nodejs/bin:$PATH HOME=/home/node
COPY package.json package-lock.json ./
COPY --from=build --chown=1000:1000 /data /data
COPY --from=build --chown=1000:1000 /home/node /home/node
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY src/server ./src/server
COPY src/shared ./src/shared
USER 1000:1000
EXPOSE 4521
ENTRYPOINT []
CMD ["node", "--env-file-if-exists=.env", "src/server/index.ts"]
