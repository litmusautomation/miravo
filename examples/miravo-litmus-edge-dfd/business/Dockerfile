FROM oven/bun:1.4.3-alpine
WORKDIR /app
COPY main.ts journal.ts ./
HEALTHCHECK --interval=5s --timeout=3s --retries=3 CMD ["bun", "main.ts", "--health"]
CMD ["bun", "main.ts"]
