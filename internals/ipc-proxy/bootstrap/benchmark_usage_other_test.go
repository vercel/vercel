//go:build !linux && !darwin

package main

func benchmarkResourceUsage() (*float64, *uint64) { return nil, nil }
