FROM node:20-alpine
WORKDIR /app
COPY backend/package.json ./
RUN npm install --omit=dev
COPY backend/ .
COPY database /database
EXPOSE 3000
CMD ["sh","-c","node scripts/migrate.js && node src/server.js"]
