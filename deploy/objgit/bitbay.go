// Added to the pinned objgitd source by build.sh.
package main

import (
	"context"
	"crypto/subtle"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"regexp"

	tstorage "github.com/tigrisdata/storage-go"
)

func r2Client(ctx context.Context) (*tstorage.Client, error) {
	endpoint := os.Getenv("R2_ENDPOINT")
	u, err := url.Parse(endpoint)
	if err != nil || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return nil, fmt.Errorf("invalid R2_ENDPOINT")
	}
	local := u.Hostname() == "127.0.0.1" || u.Hostname() == "::1"
	if !(local && u.Scheme == "http") && !(u.Scheme == "https" && u.Path == "" &&
		regexp.MustCompile(`^[a-f0-9]{32}(\.(eu|fedramp))?\.r2\.cloudflarestorage\.com$`).MatchString(u.Host)) {
		return nil, fmt.Errorf("use the HTTPS R2 S3 endpoint or a loopback test endpoint")
	}
	if len(os.Getenv("OBJGIT_TOKEN")) < 32 {
		return nil, fmt.Errorf("OBJGIT_TOKEN must be at least 32 bytes")
	}
	if *sshBind != "" || *metricsBind != "" || *allowHooks || *allowLFS || *allowKubernetes {
		return nil, fmt.Errorf("Bitbay only supports authenticated Git HTTP")
	}
	key, secret := os.Getenv("AWS_ACCESS_KEY_ID"), os.Getenv("AWS_SECRET_ACCESS_KEY")
	if key == "" || secret == "" {
		return nil, fmt.Errorf("missing R2 bucket credentials")
	}
	return tstorage.New(ctx, tstorage.WithEndpoint(endpoint), tstorage.WithPathStyle(true),
		tstorage.WithRegion("auto"), tstorage.WithAccessKeypair(key, secret))
}

// Restrict the daemon to the RPCs used by Bitbay. Do not expose admin routes,
// anonymous transports or the client's service credential to Git handlers.
func bitbayHandler(next http.Handler) http.Handler {
	expected := []byte("Bearer " + os.Getenv("OBJGIT_TOKEN"))
	route := regexp.MustCompile(`^/[a-z0-9-]+/[a-z0-9-]+\.git/(info/refs|git-upload-pack|git-receive-pack)$`)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), expected) != 1 {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		if !route.MatchString(r.URL.EscapedPath()) {
			http.NotFound(w, r)
			return
		}
		r.Header.Del("Authorization")
		next.ServeHTTP(w, r)
	})
}
