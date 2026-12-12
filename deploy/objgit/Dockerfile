FROM golang:1.26.3-bookworm AS build
WORKDIR /build
COPY build.sh bitbay.go r2.patch ./
RUN ./build.sh /out

FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=build /out/ /
ENV AWS_REQUEST_CHECKSUM_CALCULATION=when_required AWS_RESPONSE_CHECKSUM_VALIDATION=when_required
EXPOSE 8080
ENTRYPOINT ["/objgitd", "-http-bind=:8080", "-metrics-bind=", "-allow-push", "-erofs-snapshots=false", "-snapshot-cache-bytes=0", "-pack-cache-bytes=268435456"]
