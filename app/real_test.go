package main

import (
	"context"
	"os"
	"testing"
)

// Downloads the real Windows tools: VS_REAL=<folder> go test -run Real
func TestRealTools(t *testing.T) {
	dir := os.Getenv("VS_REAL")
	if dir == "" {
		t.Skip()
	}
	for _, x := range toolsFor("windows") {
		if err := install(context.Background(), dir, x, func(float64) {}); err != nil {
			t.Error(x.name, err)
		}
	}
}
