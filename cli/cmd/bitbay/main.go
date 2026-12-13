package main

import (
	"charm.land/fang/v2"
	"context"
	_ "embed"
	"encoding/json"
	"github.com/s1liconcow/Bitbay/cli/internal/app"
	"os"
	"os/signal"
	"strings"
	"syscall"
)

//go:embed VERSION
var version string

func main() {
	version = strings.TrimSpace(version)
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	cmd := app.New(version)
	machine := false
	for _, arg := range os.Args[1:] {
		if arg == "--json" || strings.HasPrefix(arg, "--json=true") {
			machine = true
		}
	}
	var err error
	if machine {
		cmd.SilenceErrors = true
		cmd.SilenceUsage = true
		err = cmd.ExecuteContext(ctx)
		if err != nil {
			_ = json.NewEncoder(os.Stderr).Encode(map[string]any{"error": err.Error()})
		}
	} else {
		err = fang.Execute(ctx, cmd, fang.WithVersion(version))
	}
	if err != nil {
		os.Exit(1)
	}
}
