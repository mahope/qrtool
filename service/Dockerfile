# Dynamic QR codes. Build from the repo root: docker build -f service/Dockerfile .
FROM node:24-alpine
WORKDIR /app
COPY service/ service/
# The legacy builder ignores Dockerfile.dockerignore and copies an empty service/ without failing.
RUN test -f service/server.js || { echo 'service/ is missing from the build context: build with BuildKit' >&2; exit 1; }
COPY lib/qrcode.js lib/qrcode.js
COPY fonts/schibsted-grotesk-latin.woff2 fonts/schibsted-grotesk-latin.woff2
COPY icon.svg icon.svg
RUN mkdir /data && chown node:node /data
USER node
ENV NODE_ENV=production DATABASE_PATH=/data/qrtool.db PORT=3000
VOLUME /data
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD wget -qO- http://127.0.0.1:3000/health || exit 1
CMD ["node", "service/server.js"]
