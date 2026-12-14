//go:build bundled

package main

import _ "embed"

//go:embed payload/server.tar.gz
var payload []byte

func init() { bundle = payload }
