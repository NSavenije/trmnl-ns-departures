FROM node:20-alpine
WORKDIR /app
COPY package.json index.js ./
# No dependencies - uses Node's built-in fetch.
CMD ["node", "index.js"]
