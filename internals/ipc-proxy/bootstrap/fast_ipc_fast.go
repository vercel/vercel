//go:build linux && optimized

package main

// Both the reactor and compatibility handler share the runtime client's
// serialized, reusable lifecycle encoder.
func writeEndIPC(context RequestContext) {
	ipcClient.SendEnd(context)
}
