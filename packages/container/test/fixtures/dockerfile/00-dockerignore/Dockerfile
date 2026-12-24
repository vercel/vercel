FROM node:22-alpine
WORKDIR /app
COPY . .
RUN if [ -e ignored.txt ]; then echo ".dockerignore was not applied: ignored.txt is in the image" >&2; exit 1; fi
CMD ["node", "server.js"]
