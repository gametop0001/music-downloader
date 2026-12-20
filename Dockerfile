FROM node:22-alpine

WORKDIR /app

ENV NODE_ENV=production \
    PORT=3000 \
    DOWNLOADS_DIR=/data/downloads

# 服务端本地曲库目录：先创建并交给 node 用户，确保非 root 进程可写
RUN mkdir -p /data/downloads && chown -R node:node /data/downloads

VOLUME ["/data/downloads"]

# 零运行时依赖，无需 npm install
COPY --chown=node:node package.json ./
COPY --chown=node:node server.js ./
COPY --chown=node:node public ./public

USER node

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:3000/api/health || exit 1

CMD ["node", "server.js"]
