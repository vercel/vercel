package vercelcmd

import (
	"os"
	"testing"
)

func TestDetect(t *testing.T) {
	if _, err := os.Stat("/opt/.devin"); err == nil {
		t.Skip("/opt/.devin exists on this machine")
	}
	cases := []struct {
		env  map[string]string
		want string
	}{
		{nil, ""},
		{map[string]string{"AI_AGENT": " my-agent "}, "my-agent"},
		{map[string]string{"AI_AGENT": "github-copilot-cli"}, "github-copilot"},
		// AI_AGENT wins over every other marker.
		{map[string]string{"AI_AGENT": "custom", "CLAUDECODE": "1"}, "custom"},
		{map[string]string{"CURSOR_TRACE_ID": "x"}, "cursor"},
		{map[string]string{"CURSOR_EXTENSION_HOST_ROLE": "agent-exec"}, "cursor-cli"},
		{map[string]string{"CODEX_THREAD_ID": "t"}, "codex"},
		{map[string]string{"CLAUDECODE": "1"}, "claude"},
		{map[string]string{"CLAUDE_CODE": "1", "CLAUDE_CODE_IS_COWORK": "1"}, "cowork"},
		{map[string]string{"COPILOT_CLI": "1"}, "github-copilot"},
		{map[string]string{"COPILOT_AGENT_SESSION_ID": "x"}, "github-copilot"},
		{map[string]string{"COPILOT_MODEL": "x", "COPILOT_ALLOW_ALL": "true", "COPILOT_GITHUB_TOKEN": "x"}, ""},
	}
	for _, c := range cases {
		if got := detectAgent(func(k string) string { return c.env[k] }); got != c.want {
			t.Errorf("%v: detectAgent = %q, want %q", c.env, got, c.want)
		}
	}
}

func TestNonInteractive(t *testing.T) {
	cases := []struct {
		argv     []string
		agent    bool
		stdinTTY bool
		want     bool
	}{
		{nil, false, false, false},
		{[]string{"--non-interactive"}, false, true, true},
		{nil, true, false, true}, // an agent without a terminal
		{nil, true, true, false}, // an agent on a terminal
		{[]string{"--non-interactive=false"}, true, false, false},
		{[]string{"--non-interactive", "false"}, true, false, false},
		// Upstream matches only the bare flag, so "=true" does not count.
		{[]string{"--non-interactive=true"}, false, true, false},
	}
	for _, c := range cases {
		if got := nonInteractive(c.argv, c.agent, c.stdinTTY); got != c.want {
			t.Errorf("%v agent=%v tty=%v: %v, want %v", c.argv, c.agent, c.stdinTTY, got, c.want)
		}
	}
}

func TestPrintsBanner(t *testing.T) {
	cases := []struct {
		command        string
		args           []string
		nonInteractive bool
		versionOnly    bool
		want           bool
	}{
		// The mode decides.
		{"whoami", []string{"whoami"}, false, false, true},
		{"whoami", []string{"whoami"}, true, false, false},
		// --help follows the mode, also with a machine format.
		{"", []string{"--help"}, false, false, true},
		{"", []string{"--help"}, true, false, false},
		{"whoami", []string{"whoami", "-h"}, false, false, true},
		{"whoami", []string{"whoami", "-h"}, true, false, false},
		{"api", []string{"api", "--help"}, false, false, true},
		{"api", []string{"api", "--help"}, true, false, false},
		{"whoami", []string{"whoami", "--json", "--help"}, false, false, true},
		// `vercel --version` always prints it.
		{"", []string{"--version"}, false, true, true},
		{"", []string{"--version"}, true, true, true},
		// Machine output never has it.
		{"whoami", []string{"whoami", "--json"}, false, false, false},
		{"whoami", []string{"whoami", "--format", "JSON"}, false, false, false},
		{"whoami", []string{"whoami", "--format=json"}, true, false, false},
		{"api", []string{"api", "/v2/user"}, false, false, false},
		{"", []string{"--version", "--json"}, true, true, false},
	}
	for _, c := range cases {
		if got := printsBanner(c.command, c.args, c.nonInteractive, c.versionOnly); got != c.want {
			t.Errorf("%q %v nonInteractive=%v versionOnly=%v: %v, want %v", c.command, c.args, c.nonInteractive, c.versionOnly, got, c.want)
		}
	}
}
