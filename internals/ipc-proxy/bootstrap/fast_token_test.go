//go:build linux && optimized

package main

import (
	"strings"
	"testing"
)

func TestTokenTableMatchesOriginal(t *testing.T) {
	for n := 0; n < 256; n++ {
		b := byte(n)
		want := b > 32 && b < 127 && !strings.ContainsRune("()<>@,;:\\\"/[]?={}\t", rune(b))
		if token(b) != want {
			t.Fatalf("token %d", n)
		}
	}
}
