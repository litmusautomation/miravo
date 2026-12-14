FROM oven/bun:1.4.3-alpine
RUN mkdir /orders /journal /out && chown 10001:10001 /orders /journal /out
USER 10001:10001
WORKDIR /app
COPY main.ts journal.ts audit.ts ./
HEALTHCHECK --interval=5s --timeout=3s --retries=3 CMD ["bun", "main.ts", "--health"]
CMD ["bun", "main.ts"]
