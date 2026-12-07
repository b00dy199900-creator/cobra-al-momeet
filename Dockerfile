FROM node:22-bookworm-slim

WORKDIR /app

RUN corepack enable && corepack prepare pnpm@9.12.0 --activate

COPY package.json pnpm-lock.yaml .npmrc ./
RUN pnpm install --frozen-lockfile

COPY . .
RUN pnpm build
RUN pnpm exec expo export --platform web --output-dir dist/web

ENV NODE_ENV=production
EXPOSE 3000
CMD ["node", "dist/index.js"]
