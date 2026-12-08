# syntax=docker/dockerfile:1
FROM rust:1.100.0-bookworm AS build
ENV RUSTUP_TOOLCHAIN=1.100.0
RUN --mount=type=bind,target=/src \
    apt-get update && apt-get install -y --no-install-recommends protobuf-compiler cmake && \
    cd /src && CARGO_TARGET_DIR=/tmp/target cargo build --release --locked -p append-proxy --bin append-proxy && \
    install -m 0755 /tmp/target/release/append-proxy /usr/local/bin/append-proxy && \
    rm -rf /tmp/target /usr/local/cargo/registry /usr/local/cargo/git /var/lib/apt/lists/*

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*
COPY --from=build /usr/local/bin/append-proxy /usr/local/bin/append-proxy
USER 65532:65532
ENTRYPOINT ["/usr/local/bin/append-proxy"]
