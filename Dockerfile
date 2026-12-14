FROM node:22-bookworm-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm install --no-audit --no-fund && npm install -g tsx@4.21.0

COPY . .
RUN npm run build

ENV NODE_ENV=production \
    PORT=8090 \
    DATA_DIR=/app/data

EXPOSE 8090

CMD ["tsx", "server.ts"]
