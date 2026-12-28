FROM node:24-slim AS frontend
WORKDIR /frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

FROM python:3.14-slim
LABEL app=pineventory

WORKDIR /app

RUN apt-get update && apt-get install -y make && rm -rf /var/lib/apt/lists/*

COPY . .
RUN pip install --no-cache-dir -e .
COPY --from=frontend /frontend/dist frontend/dist

# Runs the bot. docker-compose.yml also runs the website from this image.
CMD ["sh", "-c", "python -m app.db.migrations.migrate && python -m app.main"]
