# Build stage: minify CSS/JS
FROM node:26-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
# Only esbuild is a regular dependency; test and quality tools are devDependencies.
RUN npm ci --omit=dev
COPY . .
# Set permissions here: a chmod in the nginx stage would store every file twice.
RUN npm run build && chmod -R 755 dist

# Production stage: serve with nginx
FROM nginx:alpine-slim

# Copy nginx configuration
COPY nginx.conf /etc/nginx/conf.d/default.conf

# Copy built/minified files from build stage
COPY --from=build /app/dist/ /usr/share/nginx/html/

EXPOSE 80
HEALTHCHECK --interval=30s --timeout=3s CMD wget -q -O /dev/null http://127.0.0.1/ || exit 1
CMD ["nginx", "-g", "daemon off;"]
