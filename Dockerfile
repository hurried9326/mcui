# syntax=docker/dockerfile:1

ARG GO_VERSION=1.26.11

FROM --platform=$BUILDPLATFORM node:22-alpine AS frontend-builder

WORKDIR /src
RUN npm install --global pnpm@10

COPY frontend/package.json frontend/pnpm-lock.yaml frontend/pnpm-workspace.yaml ./frontend/
RUN cd frontend && pnpm install --frozen-lockfile

COPY frontend/ ./frontend/
RUN mkdir -p internal/master/dist && cd frontend && pnpm run build

FROM --platform=$BUILDPLATFORM golang:${GO_VERSION}-alpine AS go-builder

ARG TARGETOS
ARG TARGETARCH
ARG AGENT_VERSION=dev

WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download

COPY . .
COPY --from=frontend-builder /src/internal/master/dist/ ./internal/master/dist/
RUN mkdir -p /out/bin \
    && CGO_ENABLED=0 GOOS=${TARGETOS} GOARCH=${TARGETARCH} go build -trimpath -ldflags="-s -w" -o /out/mcui-master ./cmd/master \
    && CGO_ENABLED=0 GOOS=${TARGETOS} GOARCH=${TARGETARCH} go build -trimpath -ldflags="-s -w -X github.com/hurried9326/mcui/internal/agent/tunnel.AgentVersion=${AGENT_VERSION}" -o /out/bin/mcui-agent-${TARGETOS}-${TARGETARCH} ./cmd/agent

FROM alpine:3.22 AS runtime

RUN apk add --no-cache ca-certificates tzdata \
    && addgroup -S -g 10001 mcui \
    && adduser -S -D -H -u 10001 -G mcui mcui \
    && mkdir -p /app/bin /data \
    && chown -R mcui:mcui /data

WORKDIR /app
COPY --from=go-builder /out/mcui-master ./mcui-master
COPY --from=go-builder /out/bin/ ./bin/

USER 10001:10001
EXPOSE 2053
ENTRYPOINT ["./mcui-master"]
CMD ["-addr", ":2053", "-db", "/data/mcui.db", "-bin-dir", "/app/bin"]
