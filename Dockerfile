# «Цифровий слід» worker: Telegram bot + pi agent + Maigret.
FROM node:24-slim

COPY --from=ghcr.io/astral-sh/uv:0.12 /uv /uvx /usr/local/bin/
ENV UV_TOOL_BIN_DIR=/usr/local/bin UV_PYTHON_INSTALL_DIR=/opt/python
RUN uv tool install --python 3.13 maigret==0.6.6 && maigret --version

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src

ENV NODE_ENV=production MAIGRET_BIN=maigret BOT_SCAN_COOLDOWN_MIN=1440
# Scan outputs contain personal data: they live only on the machine's ephemeral disk.
RUN useradd --create-home --uid 1001 app && mkdir -p runs data && chown -R app /app
USER app
CMD ["npx", "tsx", "src/bot/main.ts"]
