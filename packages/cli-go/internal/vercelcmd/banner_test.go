package vercelcmd

import (
	"strings"
	"testing"
)

// The version line follows the mode of the run: a non-interactive run gets
// none. `vercel --version` always prints it, and machine output never does.
func TestVersionBannerFollowsTheMode(t *testing.T) {
	const banner = "Vercel CLI 0.0.0-dev\n"
	agent := map[string]string{"AI_AGENT": "codex"}
	for _, c := range []struct {
		name     string
		env      map[string]string
		stdinTTY bool
		args     []string
		want     bool
	}{
		{"person with no terminal", nil, false, []string{"whoami"}, true},
		{"person at a terminal", nil, true, []string{"whoami"}, true},
		{"CI", map[string]string{"CI": "1"}, false, []string{"whoami"}, true},
		{"agent with no terminal", agent, false, []string{"whoami"}, false},
		{"agent marker at a terminal", agent, true, []string{"whoami"}, true},
		{"--non-interactive", nil, true, []string{"whoami", "--non-interactive"}, false},
		{"agent with --non-interactive=false", agent, false, []string{"whoami", "--non-interactive=false"}, true},
		{"the option two times, the second one false", nil, false, []string{"whoami", "--non-interactive", "--non-interactive=false"}, true},
		{"--version for a person", nil, false, []string{"--version"}, true},
		{"--version for an agent with no terminal", agent, false, []string{"--version"}, true},
		{"-v for an agent with no terminal", agent, false, []string{"-v"}, true},
		{"--version with --non-interactive", nil, false, []string{"--version", "--non-interactive"}, true},
		{"root help in an interactive run", nil, false, []string{"--help"}, true},
		{"root help for an agent with no terminal", agent, false, []string{"--help"}, false},
		{"root help for an agent marker at a terminal", agent, true, []string{"--help"}, true},
		{"command help in an interactive run", nil, false, []string{"whoami", "--help"}, true},
		{"command help for an agent with no terminal", agent, false, []string{"whoami", "--help"}, false},
		{"command help with --non-interactive", nil, true, []string{"whoami", "--help", "--non-interactive"}, false},
		{"--json", nil, true, []string{"whoami", "--json"}, false},
		{"--json for an agent", agent, false, []string{"whoami", "--json"}, false},
	} {
		t.Run(c.name, func(t *testing.T) {
			h := newHarness(t)
			h.write("cfg/auth.json", loggedIn)
			h.routes["GET /v2/user"] = user
			h.routes["GET /teams/team_acme"] = acme
			for k, v := range c.env {
				h.env[k] = v
			}
			h.stdinTTY = c.stdinTTY
			if code := h.run(c.args...); code != 0 {
				t.Fatalf("exit %d: %s", code, h.stderr)
			}
			if got := strings.HasPrefix(h.stderr.String(), banner); got != c.want {
				t.Errorf("banner printed = %v, want %v; stderr:\n%s", got, c.want, h.stderr)
			}
			if !c.want && strings.Contains(h.stderr.String(), "Vercel CLI") {
				t.Errorf("stderr names the CLI:\n%s", h.stderr)
			}
			if h.stdout.Len() == 0 {
				t.Errorf("stdout is empty")
			}
		})
	}
}

// --debug prints the mode after the banner, as upstream.
func TestModeDebugLineComesAfterTheBanner(t *testing.T) {
	h := newHarness(t)
	h.write("cfg/auth.json", loggedIn)
	h.routes["GET /v2/user"] = user
	h.routes["GET /teams/team_acme"] = acme
	if code := h.run("whoami", "--debug"); code != 0 {
		t.Fatalf("exit %d: %s", code, h.stderr)
	}
	stderr := h.stderr.String()
	banner, mode := strings.Index(stderr, "Vercel CLI 0.0.0-dev\n"), strings.Index(stderr, "Agent/TTY/nonInteractive:")
	if banner != 0 || mode < banner {
		t.Errorf("banner at %d, mode line at %d; stderr:\n%s", banner, mode, stderr)
	}
}
